//! When chat state on disk is on (see `local_llm::chat_state`): at turn
//! start, save the slot's outgoing chat if another one takes over, then
//! restore this chat's saved state when the slot doesn't hold it. Saving
//! is lazy (see `chat_save`): handover here, plus switch-off / quit /
//! restart (`save_before_kill`) and imminent idle unload (`idle_save`).
//!
//! Safety rules: everything is best effort — a failed restore or save
//! never fails the turn (the chat just re-reads), and a bad file is
//! deleted. Slot I/O runs one at a time per server (`gate`). When turns
//! overlap on the single slot, nobody knows whose conversation it holds:
//! no restore, no save.

use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use anyhow::Result;

use super::super::chat_state::{
    plan::{self, Owner, RestorePlan},
    valid_session, Store,
};
use super::super::launch::LaunchConfig;
use super::{
    chat_save::SaveTarget, gate::Wait, lifecycle::Granted, slot_http::SlotAction, Manager,
};

/// Longest a turn waits for other slot I/O before skipping restore.
const TURN_IO_WAIT: Duration = Duration::from_secs(60);
/// Bound for a restore.
const RESTORE_TIMEOUT: Duration = Duration::from_secs(180);

impl Manager {
    /// Model is awake and the turn reserved: hand the slot over to
    /// `session` — saving the chat it held first — and restore `session`'s
    /// saved state if the slot doesn't hold it.
    pub(super) fn prepare_chat_state(
        &self,
        granted: &Granted,
        session: Option<&str>,
        cancel: &AtomicBool,
    ) -> Result<()> {
        let Some(session) = session.filter(|s| valid_session(s)) else {
            return Ok(());
        };
        if !granted.config.chat_state_on_disk {
            return Ok(());
        }
        let runtime = &granted.runtime;
        let _io = match runtime.io.acquire(TURN_IO_WAIT, Some(cancel)) {
            Ok(ticket) => ticket,
            Err(Wait::Cancelled) => return Err(super::super::StartCancelled.into()),
            Err(Wait::TimedOut) => {
                tracing::warn!("Saved chat state busy for 60s; this turn reads its chat");
                return Ok(());
            }
        };
        if runtime.active_turns() > 1 {
            runtime.set_owner(None);
            return Ok(());
        }
        let target = SaveTarget {
            host: Arc::clone(&self.host),
            runtime: Arc::clone(runtime),
            endpoint: granted.endpoint.clone(),
            token: granted.token.clone(),
            config: granted.config.clone(),
        };
        if runtime.owner().is_some_and(|o| o.session != session) {
            // Handover: this turn's lease is the only one, and it hasn't
            // sent anything yet.
            target.save_locked(self.save_timing.handover_save, 1);
        }
        let store = Store::new(self.host.chat_state_dir());
        let identity = self.host.identity(&granted.config);
        let file = store.valid_for(session, &identity);
        let slot = self.host.slots(&granted.endpoint, &granted.token).ok();
        let owner = runtime.owner();
        let decision = plan::plan_restore(
            owner.as_ref(),
            session,
            slot.map(|s| s.tokens),
            file.is_some(),
        );
        match decision {
            RestorePlan::AlreadyHeld => {}
            RestorePlan::Restore => {
                runtime.restoring.store(true, Ordering::SeqCst);
                let restored = self.restore(&store, granted, session);
                runtime.restoring.store(false, Ordering::SeqCst);
                // The slot now equals the file: nothing to save yet.
                runtime.set_owner(Some(Owner {
                    session: session.to_string(),
                    tokens: restored,
                }));
                if cancel.load(Ordering::SeqCst) {
                    return Err(super::super::StartCancelled.into());
                }
            }
            RestorePlan::Nothing => runtime.set_owner(Some(Owner {
                session: session.to_string(),
                tokens: None,
            })),
        }
        Ok(())
    }

    /// Restored token count, `None` when it failed (file deleted).
    fn restore(&self, store: &Store, granted: &Granted, session: &str) -> Option<u32> {
        let started = Instant::now();
        let name = Store::state_name(session);
        match self.host.slot_io(
            &granted.endpoint,
            &granted.token,
            SlotAction::Restore,
            &name,
            RESTORE_TIMEOUT,
        ) {
            Ok(io) => {
                store.touch(session);
                tracing::info!(
                    tokens = io.tokens,
                    bytes = io.bytes,
                    ms = started.elapsed().as_millis() as u64,
                    "Restored saved local chat state"
                );
                Some(io.tokens).filter(|t| *t > 0)
            }
            Err(error) => {
                // llama.cpp clears the slot on a failed restore; the chat
                // just reads its conversation. Don't retry a bad file.
                tracing::warn!(error = %format!("{error:#}"), "Saved local chat state could not be restored; deleting it");
                store.remove(session);
                None
            }
        }
    }

    /// The live server's slot as a save target.
    pub(super) fn live_save_target(&self) -> Option<SaveTarget> {
        self.with_live_server(|s| SaveTarget {
            host: Arc::clone(&self.host),
            runtime: Arc::clone(&s.runtime),
            endpoint: s.endpoint(),
            token: s.instance.token.clone(),
            config: s.config.clone(),
        })
    }

    /// The live server is about to be killed (switch-off, Stop, quit,
    /// restart): save its chat first, within `budget`, and leave no slot
    /// I/O running. Never fails; never waits longer than `budget`.
    /// `next` = the config a restart relaunches with: when its saved
    /// state wouldn't be usable there (other model / window / thinking),
    /// the launch sweep deletes it anyway, so nothing is written.
    pub(super) fn save_before_kill(&self, budget: Duration, next: Option<&LaunchConfig>) {
        let Some(target) = self.live_save_target() else {
            return;
        };
        let usable_next = next.is_none_or(|next| {
            next.chat_state_on_disk
                && self.host.identity(next) == self.host.identity(&target.config)
        });
        if usable_next {
            target.save(budget, 0);
        } else {
            // Still let in-flight slot I/O finish before the kill.
            drop(target.runtime.io.acquire(budget, None));
        }
    }
}
