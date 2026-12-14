//! Writing a chat's slot to disk — only when its state is about to be
//! lost (switch-off, quit, restart, imminent idle unload, another chat
//! taking the slot), never after every turn: a long chat on a big model
//! is gigabytes, and rewriting that per message wears the SSD.
//!
//! A save happens only when the setting is on, the slot holds one known
//! chat, the model is awake (a sleeping one has nothing left — and
//! `/slots` would wake it), and the state changed since that chat's last
//! save or restore. Then the disk rules in `chat_state::plan` apply.

use std::{
    sync::{atomic::Ordering, Arc},
    time::{Duration, Instant},
};

use super::super::{
    chat_state::{
        now_secs,
        plan::{self, Limits, Owner, SaveDecision, SkipReason},
        Meta, Store,
    },
    launch::LaunchConfig,
};
use super::{host::Host, runtime::Runtime, slot_http::SlotAction};

/// One server instance's slot, as far as saving is concerned.
pub(super) struct SaveTarget {
    pub host: Arc<dyn Host>,
    pub runtime: Arc<Runtime>,
    pub endpoint: String,
    pub token: String,
    pub config: LaunchConfig,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Saved {
    Written,
    /// Nothing new since the last save / restore.
    Clean,
    Skipped,
}

impl SaveTarget {
    /// Acquire the slot-I/O gate (bounded) and save if needed. `turns`
    /// = leases that may be active (0, or 1 for a handover by the turn
    /// that is about to use the slot).
    pub fn save(&self, budget: Duration, turns: u32) -> Saved {
        let started = Instant::now();
        let Ok(_io) = self.runtime.io.acquire(budget, Some(&self.runtime.stop)) else {
            return Saved::Skipped;
        };
        self.save_locked(budget.saturating_sub(started.elapsed()), turns)
    }

    /// [`Self::save`] for a caller already holding the gate.
    pub fn save_locked(&self, budget: Duration, turns: u32) -> Saved {
        let runtime = &self.runtime;
        if !self.config.chat_state_on_disk
            || runtime.stop.load(Ordering::SeqCst)
            || runtime.active_turns() > turns
            || !self.host.settings().chat_state_on_disk
        {
            return Saved::Skipped;
        }
        let Some(owner) = runtime.owner() else {
            return Saved::Skipped;
        };
        // Fresh, non-waking check: a slept model already lost the state.
        match self.host.probe(&self.endpoint, &self.token) {
            Ok(props) if !props.is_sleeping => runtime.record(&props),
            Ok(props) => {
                runtime.record(&props);
                return Saved::Skipped;
            }
            Err(_) => return Saved::Skipped,
        }
        let Ok(slot) = self.host.slots(&self.endpoint, &self.token) else {
            return Saved::Skipped;
        };
        if slot.processing || slot.tokens == 0 {
            return Saved::Skipped;
        }
        if owner.tokens == Some(slot.tokens) {
            return Saved::Clean;
        }
        let store = Store::new(self.host.chat_state_dir());
        let identity = self.host.identity(&self.config);
        if store
            .load_meta(&owner.session)
            .is_some_and(|m| m.identity == identity && m.tokens == slot.tokens)
        {
            self.mark_clean(&owner.session, slot.tokens);
            return Saved::Clean;
        }
        let written = self.write(&store, &identity, &owner.session, slot.tokens, budget);
        if written {
            self.mark_clean(&owner.session, slot.tokens);
            Saved::Written
        } else {
            Saved::Skipped
        }
    }

    fn mark_clean(&self, session: &str, tokens: u32) {
        self.runtime.set_owner(Some(Owner {
            session: session.to_string(),
            tokens: Some(tokens),
        }));
    }

    fn write(
        &self,
        store: &Store,
        identity: &super::super::chat_state::Identity,
        session: &str,
        tokens: u32,
        budget: Duration,
    ) -> bool {
        let limits = Limits::default();
        let estimate = plan::estimate_bytes(
            tokens,
            store.measured_bytes_per_token(identity),
            self.host.kv_bytes_per_token(&self.config.model),
        );
        let Some(free) = self.host.free_bytes(store.dir()) else {
            tracing::warn!("Local chat save skipped: free disk space unknown");
            return false;
        };
        match plan::plan_save(
            session,
            tokens,
            estimate,
            free,
            &store.budget_view(),
            limits,
        ) {
            SaveDecision::Skip(SkipReason::TooSmall) => {
                // Short chat now (e.g. compacted): an older, bigger file
                // would only waste disk.
                store.remove(session);
                return false;
            }
            SaveDecision::Skip(reason) => {
                tracing::info!(?reason, tokens, estimate, free, "Local chat save skipped");
                return false;
            }
            SaveDecision::Save { evict } => {
                for other in evict {
                    store.remove(&other);
                }
            }
        }
        if std::fs::create_dir_all(store.dir()).is_err() {
            return false;
        }
        let started = Instant::now();
        let part = Store::part_name(session);
        let io =
            match self
                .host
                .slot_io(&self.endpoint, &self.token, SlotAction::Save, &part, budget)
            {
                Ok(io) => io,
                Err(error) => {
                    store.remove_part(session);
                    tracing::warn!(error = %format!("{error:#}"), "Local chat save failed");
                    return false;
                }
            };
        let bytes = io.bytes.max(store.part_bytes(session));
        let free_after = self.host.free_bytes(store.dir()).unwrap_or(0);
        if !plan::keep_written(bytes, free_after, limits) {
            store.remove_part(session);
            tracing::info!(
                bytes,
                free_after,
                "Local chat save discarded: over the disk limits"
            );
            return false;
        }
        let meta = Meta {
            identity: identity.clone(),
            tokens: if io.tokens > 0 { io.tokens } else { tokens },
            bytes,
            last_used: now_secs(),
        };
        if let Err(error) = store.promote(session, &meta) {
            store.remove(session);
            tracing::warn!(error = %format!("{error:#}"), "Local chat save could not be kept");
            return false;
        }
        // The estimate can be low (first save on a model): trim others.
        for other in plan::evictions_to_fit(session, &store.budget_view(), limits.budget) {
            store.remove(&other);
        }
        tracing::info!(
            tokens = meta.tokens,
            bytes,
            ms = started.elapsed().as_millis() as u64,
            "Saved local chat state"
        );
        true
    }
}
