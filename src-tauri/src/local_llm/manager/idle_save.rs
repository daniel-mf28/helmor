//! Save before idle unload. llama.cpp sleeps on its own after the idle
//! timeout and destroys the slot; Helmor can't hook that. So once a chat
//! has been quiet for [`due_after`] (well before the engine's timer), the
//! slot is saved — once per quiet period. The save is itself a queued
//! task that restarts the engine's idle timer, which only delays the
//! unload by one period; it never repeats until a new turn ends, so it
//! can't keep the model awake forever. Idle = Never: no periodic save.

use std::{
    sync::{atomic::Ordering, Arc},
    time::{Duration, Instant},
};

use super::{chat_save::SaveTarget, runtime::Runtime};

/// Bound for the pre-sleep save (nothing waits on it).
const IDLE_SAVE: Duration = Duration::from_secs(180);

/// When saves run and how long they may take (a test seam).
#[derive(Debug, Clone, Copy)]
pub(super) struct SaveTiming {
    /// How often the idle saver looks.
    pub tick: Duration,
    /// Overrides [`due_after`].
    pub due_override: Option<Duration>,
    /// Bound for saving before a restart / switch-off / Stop kills.
    pub kill_save: Duration,
    /// Bound for saving on app quit (quit must not hang).
    pub quit_save: Duration,
    /// Bound for saving the outgoing chat on handover.
    pub handover_save: Duration,
}

impl Default for SaveTiming {
    fn default() -> Self {
        Self {
            tick: Duration::from_secs(5),
            due_override: None,
            kill_save: Duration::from_secs(30),
            quit_save: Duration::from_secs(12),
            handover_save: Duration::from_secs(60),
        }
    }
}

/// Quiet time before saving: `max(idle − 60 s, idle / 2)`.
pub(super) fn due_after(idle_minutes: u32) -> Duration {
    let idle = Duration::from_secs(u64::from(idle_minutes) * 60);
    idle.saturating_sub(Duration::from_secs(60)).max(idle / 2)
}

/// Is the pre-sleep save due now? (pure)
pub(super) fn idle_save_due(runtime: &Runtime, due: Duration, now: Instant) -> bool {
    runtime.active_turns() == 0
        && runtime.background_requests() == 0
        && !runtime.is_sleeping()
        && !runtime.idle_saved.load(Ordering::SeqCst)
        && runtime.owner().is_some()
        && runtime
            .quiet_since()
            .is_some_and(|since| now.saturating_duration_since(since) >= due)
}

/// One thread per server instance with chat state on and idle unload set.
pub(super) fn spawn(target: SaveTarget, timing: SaveTiming) {
    let minutes = target.config.idle_sleep_minutes;
    if !target.config.chat_state_on_disk || minutes == 0 {
        return;
    }
    let due = timing.due_override.unwrap_or_else(|| due_after(minutes));
    let spawned = std::thread::Builder::new()
        .name("local-llm-idle-save".to_string())
        .spawn(move || run(&target, due, timing.tick));
    if let Err(error) = spawned {
        tracing::warn!(error = %error, "Could not start the local chat idle saver");
    }
}

fn run(target: &SaveTarget, due: Duration, tick: Duration) {
    let runtime: &Arc<Runtime> = &target.runtime;
    loop {
        let step = Instant::now() + tick;
        while Instant::now() < step {
            if runtime.stop.load(Ordering::SeqCst) {
                return;
            }
            std::thread::sleep(tick.min(Duration::from_millis(250)));
        }
        if idle_save_due(runtime, due, Instant::now()) {
            // Once per quiet period, whatever the outcome.
            runtime.idle_saved.store(true, Ordering::SeqCst);
            target.save(IDLE_SAVE, 0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_llm::chat_state::plan::Owner;

    #[test]
    fn due_well_before_the_engine_sleeps() {
        assert_eq!(due_after(2), Duration::from_secs(60));
        assert_eq!(due_after(5), Duration::from_secs(240));
        assert_eq!(due_after(30), Duration::from_secs(1740));
        assert_eq!(due_after(0), Duration::ZERO);
    }

    #[test]
    fn due_only_once_after_a_quiet_period_with_a_known_chat() {
        let runtime = Runtime::default();
        let due = Duration::from_secs(60);
        let t0 = Instant::now();
        assert!(!idle_save_due(&runtime, due, t0), "no turn ended yet");
        runtime.set_owner(Some(Owner {
            session: "s".into(),
            tokens: None,
        }));
        runtime.mark_quiet(t0);
        assert!(!idle_save_due(&runtime, due, t0 + Duration::from_secs(59)));
        assert!(idle_save_due(&runtime, due, t0 + Duration::from_secs(60)));
        runtime.idle_saved.store(true, Ordering::SeqCst);
        assert!(!idle_save_due(&runtime, due, t0 + Duration::from_secs(600)));
        runtime.sleeping.store(true, Ordering::SeqCst);
        runtime.idle_saved.store(false, Ordering::SeqCst);
        assert!(
            !idle_save_due(&runtime, due, t0 + Duration::from_secs(600)),
            "slept"
        );
    }
}
