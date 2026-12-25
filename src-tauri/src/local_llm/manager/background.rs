//! Admission for background requests (session titles / branch names) on
//! the local server. llama-server runs one slot (`--parallel 1`), so any
//! unrelated request overwrites the KV a coding chat left there and the
//! chat's next turn has to re-read its conversation. With a tight memory
//! budget the prompt cache (`--cache-ram`) may be 0 or too small to hold
//! that conversation, so we don't rely on it: once a coding chat has been
//! admitted on a server instance, background requests never run there.
//!
//! Admission is serialized with chat admission (`grant_turn`) and settings
//! restarts by the lifecycle lock and bound to one server instance.

use std::{
    sync::{atomic::Ordering, Arc},
    time::{Duration, Instant},
};

use anyhow::Result;

use super::{runtime::Runtime, Manager};

/// Why a background request was not admitted (logged; caller falls back).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(in super::super) enum Refusal {
    NotRunning,
    Disabled,
    Sleeping,
    ChatInProgress,
    /// A coding chat used this server; its context may still be in the slot.
    ChatResident,
}

/// A background request admitted on one server instance. Holding it keeps
/// a settings restart deferred; a coding turn's grant waits for it to end
/// before the turn's first request reaches the slot.
#[derive(Debug)]
pub(in super::super) struct BackgroundAdmission {
    pub endpoint: String,
    pub token: String,
    runtime: Arc<Runtime>,
}

impl Drop for BackgroundAdmission {
    fn drop(&mut self) {
        // `fetch_update` is deprecated (renamed `try_update`) on newer stable
        // Rust, which CI uses; `try_update` doesn't exist on older toolchains.
        #[allow(deprecated)]
        let _ = self
            .runtime
            .background
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1));
    }
}

/// Upper bound for waiting on an in-flight title before a chat's first
/// request (title requests time out at 15 s).
pub(super) const BACKGROUND_DRAIN_TIMEOUT: Duration = Duration::from_secs(20);

impl Manager {
    /// Admit one background request, or say why not. The caller should
    /// already have checked the model is awake (`is_awake_now`) — that
    /// probe is HTTP and stays outside the lock.
    pub(in super::super) fn admit_background(&self) -> Result<BackgroundAdmission, Refusal> {
        let _guard = self.lock_lifecycle();
        if !self.host.settings().enabled {
            return Err(Refusal::Disabled);
        }
        let Some((_, sleeping, runtime)) = self.live_snapshot() else {
            return Err(Refusal::NotRunning);
        };
        if sleeping {
            return Err(Refusal::Sleeping);
        }
        if runtime.active_turns() > 0 {
            return Err(Refusal::ChatInProgress);
        }
        if runtime.chat_used() {
            return Err(Refusal::ChatResident);
        }
        let (endpoint, token) = self
            .with_live_server(|s| (s.endpoint(), s.instance.token.clone()))
            .ok_or(Refusal::NotRunning)?;
        runtime.background.fetch_add(1, Ordering::SeqCst);
        Ok(BackgroundAdmission {
            endpoint,
            token,
            runtime,
        })
    }

    /// Before a turn's first request: let a title admitted earlier on the
    /// same server finish, so the chat's prompt doesn't get evicted by it.
    /// No new title can start meanwhile (`chat_used` is already set).
    pub(super) fn drain_background(
        &self,
        runtime: &Arc<Runtime>,
        cancel: &std::sync::atomic::AtomicBool,
    ) -> Result<()> {
        let started = Instant::now();
        while runtime.background_requests() > 0 {
            if cancel.load(Ordering::SeqCst) {
                return Err(super::super::StartCancelled.into());
            }
            if started.elapsed() >= BACKGROUND_DRAIN_TIMEOUT {
                tracing::warn!("Local title still running after 20s; starting the chat anyway");
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        Ok(())
    }
}
