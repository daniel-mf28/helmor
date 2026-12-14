//! Bundled `llama-server` lifecycle: spawn / readiness / idle sleep /
//! stop / orphan reaping. Public `Manager` is what the rest of the crate
//! holds (registered as Tauri state in `lib.rs`).
//!
//! - `lifecycle` — every start/restart/stop, serialized, settings read
//!   under the lock; coding turns are reserved in the same step.
//! - `agent` — turn reservation + wait-until-awake.
//! - `status` — read-only views (never take the lifecycle lock).
//! - `policy` — pure decisions; `runtime` — per-server facts + leases;
//!   `monitor` — warmup / health / keep-alive threads; `host` — I/O seam.
//! - `progress` — reading progress of a waiting turn (`/slots`, polled by
//!   the monitor); `slot_http` — llama.cpp's slot endpoints.
//! - `chat_state` (restore + handover), `chat_save` (lazy save),
//!   `idle_save` (save before idle unload), `gate` (one slot I/O at a
//!   time) — opt-in chat state on disk (rules in `local_llm::chat_state`).
//!
//! A live process is NOT a loaded model: with idle sleep on, llama.cpp
//! unloads weights + KV cache after the timeout and reloads on demand.

mod agent;
mod background;
#[cfg(test)]
mod background_tests;
mod chat_save;
mod chat_state;
#[cfg(test)]
mod chat_state_tests;
#[cfg(test)]
mod fake_host;
mod gate;
mod host;
mod idle_save;
#[cfg(test)]
mod idle_save_tests;
mod lifecycle;
#[cfg(test)]
mod live_chat_state_tests;
#[cfg(test)]
mod live_tests;
mod monitor;
mod policy;
mod progress;
#[cfg(test)]
mod race_tests;
mod runtime;
mod slot_http;
mod status;

use std::sync::{atomic::AtomicU32, Arc, Mutex};

use anyhow::Result;

use super::{server, settings::Status, LOG_TAG};
pub use agent::AgentReservation;
pub(super) use background::BackgroundAdmission;
use host::{Host, RealHost};
use lifecycle::Intent;
pub use progress::{ReadingProgress, ReadingStage};
use runtime::LiveServer;
pub use runtime::TurnLease;

/// Loopback endpoint of a loaded local model, ready for an agent turn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentEndpoint {
    pub url: String,
    pub token: String,
    /// The server's `-c` window, so the agent compacts before overflowing.
    pub context_tokens: u32,
}

/// Refuse windows too small for an agent turn: instructions, tools and a
/// real conversation with tool output (see `MIN_AGENT_CONTEXT_TOKENS`).
fn check_agent_context(context_tokens: u32) -> Result<()> {
    if context_tokens < super::MIN_AGENT_CONTEXT_TOKENS {
        anyhow::bail!(
            "The local model's context window is {context_tokens} tokens; coding needs at least {}. Raise it in Settings > Local LLM.",
            super::MIN_AGENT_CONTEXT_TOKENS
        );
    }
    Ok(())
}

pub struct Manager {
    host: Arc<dyn Host>,
    /// Serializes every lifecycle decision (see `lifecycle`). Held across
    /// spawn + load. `status()` must NOT take it.
    start_lock: Mutex<()>,
    server: Mutex<Option<LiveServer>>,
    starting: Mutex<bool>,
    /// Callers currently waiting for a sleeping model to reload.
    waking: AtomicU32,
    /// Arc so warmup/monitor threads can write back.
    last_error: Arc<Mutex<Option<String>>>,
    /// Tells a load in progress to give up (see [`Self::cancel_loading`]).
    launch_cancel: Arc<std::sync::atomic::AtomicBool>,
    /// When chat saves run and their bounds (test seam, see `idle_save`).
    save_timing: idle_save::SaveTiming,
}

impl Default for Manager {
    fn default() -> Self {
        Self::with_host(Arc::new(RealHost))
    }
}

impl Manager {
    fn with_host(host: Arc<dyn Host>) -> Self {
        Self {
            host,
            start_lock: Mutex::new(()),
            server: Mutex::new(None),
            starting: Mutex::new(false),
            waking: AtomicU32::new(0),
            last_error: Arc::new(Mutex::new(None)),
            launch_cancel: Arc::default(),
            save_timing: idle_save::SaveTiming::default(),
        }
    }

    #[cfg(test)]
    fn with_save_timing(host: Arc<dyn Host>, save_timing: idle_save::SaveTiming) -> Self {
        let mut manager = Self::with_host(host);
        manager.save_timing = save_timing;
        manager
    }

    /// Start (or adjust) the server for the saved settings — only if Local
    /// LLM is on. A running server is restarted only when no coding turn
    /// holds it, and never just to reload a sleeping model for a setting.
    pub fn start(&self) -> Result<Status> {
        self.settle(Intent::Settings)?;
        Ok(self.status())
    }

    /// Apply changed settings to a server that's already running; a
    /// stopped server stays stopped. Same protections as [`Self::start`].
    pub fn apply_settings_change(&self) -> Result<()> {
        self.settle(Intent::SettingsIfRunning).map(|_| ())
    }

    /// Local LLM was just switched off: abandon a model load in progress
    /// right away instead of letting it finish first. Never blocks. The
    /// caller follows up with [`Self::start`] / `apply_settings_change`,
    /// which re-read the switch under the lifecycle lock and stop whatever
    /// is still running — so off → on in quick succession ends up on.
    pub fn cancel_loading(&self) {
        self.launch_cancel
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }

    /// Explicit Stop: stops even with turns running. An idle chat's
    /// state is saved first (bounded).
    pub fn stop(&self) {
        self.stop_now(self.save_timing.kill_save);
    }

    /// App quit: save the idle chat's state (bounded so quit can't hang),
    /// then stop the server.
    pub fn shutdown(&self) {
        self.stop_now(self.save_timing.quit_save);
    }

    /// Lock the server slot, reap it if the child has died, then run `f`
    /// on the live instance.
    fn with_live_server<R>(&self, f: impl FnOnce(&LiveServer) -> R) -> Option<R> {
        let mut server = self.server.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(live) = server.as_mut() {
            if server::child_is_running(&mut live.instance.child) {
                return Some(f(live));
            }
            *server = None;
        }
        None
    }
}

impl Drop for Manager {
    fn drop(&mut self) {
        // App is exiting — ServerInstance::drop kills the child + pid file.
        self.kill_server();
    }
}

/// Reap an orphan llama-server left by a prior Helmor process.
pub fn sweep_orphan_server() {
    let Ok(data_dir) = crate::data_dir::data_dir() else {
        return;
    };
    server::sweep_orphan_pid(&data_dir.join("local-llm").join("server.pid"), LOG_TAG);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_context_floor() {
        assert!(check_agent_context(super::super::MIN_AGENT_CONTEXT_TOKENS).is_ok());
        let error = check_agent_context(16_384).unwrap_err().to_string();
        assert!(error.contains("16384"), "{error}");
        assert!(error.contains("Settings > Local LLM"), "{error}");
    }

    #[test]
    fn wake_guard_counts_once_and_releases() {
        use std::sync::atomic::Ordering;
        let waking = AtomicU32::new(0);
        {
            let mut guard = agent::WakeGuard::new(&waking);
            assert!(guard.begin());
            assert!(!guard.begin());
            assert_eq!(waking.load(Ordering::SeqCst), 1);
        }
        assert_eq!(waking.load(Ordering::SeqCst), 0);
    }
}
