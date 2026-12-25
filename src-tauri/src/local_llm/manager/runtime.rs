//! Per-process runtime facts shared between the manager and the
//! background monitor thread, plus the turn lease that keeps the model
//! awake for the length of a coding turn.

use std::{
    sync::{
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Instant,
};

use super::super::{chat_state::plan::Owner, launch::LaunchConfig, server::ServerInstance};
use super::gate::IoGate;

/// What the monitor last observed from `/props` (an endpoint llama.cpp
/// answers without waking the model or resetting its idle timer).
#[derive(Debug, Default)]
pub(super) struct Runtime {
    /// Set when the owning server is dropped; the monitor exits.
    pub stop: AtomicBool,
    pub sleeping: AtomicBool,
    /// Context window the server reports it allocated; 0 = not seen yet.
    pub live_context_tokens: AtomicU32,
    /// Coding turns reserved on THIS server (see [`TurnLease`]). Bound to
    /// the instance, so a replaced server's leases never count against
    /// (or protect) its successor.
    pub leases: AtomicU32,
    /// A coding chat has been admitted on THIS server. Its conversation
    /// may still occupy the single slot (KV) between turns, so background
    /// requests (titles) must not run here any more. Never cleared for the
    /// life of the instance — conservative: sleep frees the slot too, but
    /// a slept model only wakes for a request, which is usually the chat.
    pub chat_used: AtomicBool,
    /// Background requests (titles) in flight on this server.
    pub background: AtomicU32,
    /// Bumped by every granted coding turn; a turn-end save whose epoch
    /// moved on is stale (another turn started since).
    pub turn_epoch: AtomicU64,
    /// Helmor sessions of the turns holding leases (progress attribution).
    pub turn_sessions: Mutex<Vec<String>>,
    /// Whose conversation the single slot holds. Cleared on sleep and when
    /// turns overlap (then nobody knows).
    pub slot_owner: Mutex<Option<Owner>>,
    /// Prompt tokens read so far while a turn's prompt is being read.
    pub reading: Mutex<Option<u32>>,
    /// A saved chat is being loaded into the slot.
    pub restoring: AtomicBool,
    /// Serializes slot file I/O (see `gate`).
    pub io: IoGate,
    /// When the last coding turn ended (no lease since); `None` while a
    /// turn runs or before the first one.
    pub quiet_since: Mutex<Option<Instant>>,
    /// The pre-sleep save already ran for this quiet period.
    pub idle_saved: AtomicBool,
}

impl Runtime {
    pub fn is_sleeping(&self) -> bool {
        self.sleeping.load(Ordering::SeqCst)
    }

    pub fn record(&self, snapshot: &PropsSnapshot) {
        self.sleeping.store(snapshot.is_sleeping, Ordering::SeqCst);
        if snapshot.is_sleeping {
            // Sleep destroys the KV cache: the slot holds nothing now.
            self.set_owner(None);
            self.set_reading(None);
        }
        if let Some(n_ctx) = snapshot.n_ctx {
            self.live_context_tokens.store(n_ctx, Ordering::SeqCst);
        }
    }

    pub fn active_turns(&self) -> u32 {
        self.leases.load(Ordering::SeqCst)
    }

    pub fn chat_used(&self) -> bool {
        self.chat_used.load(Ordering::SeqCst)
    }

    pub fn background_requests(&self) -> u32 {
        self.background.load(Ordering::SeqCst)
    }

    pub fn owner(&self) -> Option<Owner> {
        self.slot_owner
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    pub fn set_owner(&self, owner: Option<Owner>) {
        *self.slot_owner.lock().unwrap_or_else(|p| p.into_inner()) = owner;
    }

    pub fn reading(&self) -> Option<u32> {
        *self.reading.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn set_reading(&self, read: Option<u32>) {
        *self.reading.lock().unwrap_or_else(|p| p.into_inner()) = read;
    }

    pub fn quiet_since(&self) -> Option<Instant> {
        *self.quiet_since.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// The last turn ended at `at`: a new quiet period starts.
    pub fn mark_quiet(&self, at: Instant) {
        *self.quiet_since.lock().unwrap_or_else(|p| p.into_inner()) = Some(at);
        self.idle_saved.store(false, Ordering::SeqCst);
    }

    /// A turn was granted: not quiet any more.
    pub fn mark_busy(&self) {
        *self.quiet_since.lock().unwrap_or_else(|p| p.into_inner()) = None;
    }

    pub fn has_turn_for(&self, session: &str) -> bool {
        self.turn_sessions
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .iter()
            .any(|s| s == session)
    }

    pub fn live_context_tokens(&self) -> Option<u32> {
        match self.live_context_tokens.load(Ordering::SeqCst) {
            0 => None,
            n => Some(n),
        }
    }
}

/// The parts of `GET /props` Helmor reads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct PropsSnapshot {
    pub is_sleeping: bool,
    pub n_ctx: Option<u32>,
}

impl PropsSnapshot {
    pub fn parse(body: &serde_json::Value) -> Self {
        Self {
            is_sleeping: body["is_sleeping"].as_bool().unwrap_or(false),
            n_ctx: body["default_generation_settings"]["n_ctx"]
                .as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .filter(|n| *n > 0),
        }
    }
}

/// A running server plus what it was launched with.
pub(super) struct LiveServer {
    pub instance: ServerInstance,
    pub config: LaunchConfig,
    pub runtime: Arc<Runtime>,
    /// Thinking-off template kwargs for this model (title requests).
    pub no_thinking_kwargs: serde_json::Value,
}

impl LiveServer {
    pub fn endpoint(&self) -> String {
        format!("http://127.0.0.1:{}", self.instance.port)
    }
}

impl Drop for LiveServer {
    fn drop(&mut self) {
        // `ServerInstance::drop` kills the child; stop its monitor too.
        self.runtime.stop.store(true, Ordering::SeqCst);
    }
}

/// Reservation of one specific server for a local coding turn. Taken in
/// the same locked step that picks (or starts) the server, held through
/// readiness and the whole stream — tool gaps included — and released on
/// drop (done, error, cancel). While any exist, that server is never
/// restarted for a settings change or another chat's model, and its idle
/// timer is kept from unloading the model.
#[derive(Debug)]
pub struct TurnLease {
    runtime: Arc<Runtime>,
    session: Option<String>,
}

impl TurnLease {
    #[cfg(test)]
    pub(super) fn acquire(runtime: &Arc<Runtime>) -> Self {
        Self::acquire_for(runtime, None)
    }

    /// Reserve `runtime` for a turn of Helmor session `session`.
    pub(super) fn acquire_for(runtime: &Arc<Runtime>, session: Option<&str>) -> Self {
        runtime.leases.fetch_add(1, Ordering::SeqCst);
        if let Some(session) = session {
            runtime
                .turn_sessions
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .push(session.to_string());
        }
        Self {
            runtime: Arc::clone(runtime),
            session: session.map(str::to_string),
        }
    }

    /// The server this turn was reserved on is still the live one.
    #[cfg(test)]
    pub(super) fn is_for(&self, runtime: &Arc<Runtime>) -> bool {
        Arc::ptr_eq(&self.runtime, runtime)
    }
}

impl Drop for TurnLease {
    fn drop(&mut self) {
        if let Some(session) = &self.session {
            let mut sessions = self
                .runtime
                .turn_sessions
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            if let Some(i) = sessions.iter().position(|s| s == session) {
                sessions.remove(i);
            }
        }
        // `fetch_update` is deprecated (renamed `try_update`) on newer stable
        // Rust, which CI uses; `try_update` doesn't exist on older toolchains.
        #[allow(deprecated)]
        let _ = self
            .runtime
            .leases
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1));
        if self.runtime.active_turns() == 0 {
            self.runtime.set_reading(None);
            self.runtime.mark_quiet(Instant::now());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leases_are_bound_to_one_server_instance() {
        let first = Arc::new(Runtime::default());
        let second = Arc::new(Runtime::default());
        let a = TurnLease::acquire(&first);
        let b = TurnLease::acquire(&first);
        assert_eq!(first.active_turns(), 2);
        assert_eq!(second.active_turns(), 0);
        assert!(a.is_for(&first) && !a.is_for(&second));
        drop(a);
        assert_eq!(first.active_turns(), 1);
        drop(b);
        assert_eq!(first.active_turns(), 0);
    }

    #[test]
    fn parses_props_awake_and_sleeping() {
        let awake = PropsSnapshot::parse(&serde_json::json!({
            "is_sleeping": false,
            "default_generation_settings": { "n_ctx": 65536 }
        }));
        assert_eq!(
            awake,
            PropsSnapshot {
                is_sleeping: false,
                n_ctx: Some(65_536)
            }
        );
        let sleeping = PropsSnapshot::parse(&serde_json::json!({ "is_sleeping": true }));
        assert!(sleeping.is_sleeping);
        assert_eq!(sleeping.n_ctx, None);
    }

    #[test]
    fn runtime_keeps_last_known_context_across_sleep() {
        let runtime = Runtime::default();
        assert_eq!(runtime.live_context_tokens(), None);
        runtime.record(&PropsSnapshot {
            is_sleeping: false,
            n_ctx: Some(32_768),
        });
        runtime.record(&PropsSnapshot {
            is_sleeping: true,
            n_ctx: None,
        });
        assert!(runtime.is_sleeping());
        assert_eq!(runtime.live_context_tokens(), Some(32_768));
    }
}
