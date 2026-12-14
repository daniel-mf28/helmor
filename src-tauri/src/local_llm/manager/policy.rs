//! Pure decisions: what phase to show, and what a start request may do to
//! the running server. Kept free of I/O so they're testable.
//!
//! The one invariant: a server with reserved coding turns is never
//! restarted or stopped by anything except an explicit user Stop /
//! turning Local LLM off.

use super::super::{launch::LaunchConfig, settings::Phase};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RestartPolicy {
    /// A coding turn needs the model now: reloading is unavoidable anyway.
    Agent,
    /// The user changed a setting: don't reload a sleeping model or
    /// interrupt a turn just to apply it.
    Settings,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Decision {
    Reuse,
    Restart,
    /// No model selected any more and nothing running on it: stop.
    Stop,
    /// Keep the live server; the change applies on a later start.
    Defer,
    /// A new turn wants a different model while other turns run on the
    /// live one. Refused — never routed to the wrong model, never by
    /// killing the other turns.
    Conflict {
        live_model: String,
        active_turns: u32,
    },
}

pub(super) fn decide(
    live: &LaunchConfig,
    desired: &LaunchConfig,
    sleeping: bool,
    active_turns: u32,
    policy: RestartPolicy,
) -> Decision {
    if live == desired {
        return Decision::Reuse;
    }
    if active_turns > 0 {
        let model_differs = live.model != desired.model;
        return match policy {
            RestartPolicy::Agent if model_differs => Decision::Conflict {
                live_model: live.model.clone(),
                active_turns,
            },
            // Same model, other launch knobs (context, thinking, idle):
            // run on the live server; the change waits for a free moment.
            _ => Decision::Defer,
        };
    }
    if desired.model.is_empty() {
        return Decision::Stop;
    }
    if policy == RestartPolicy::Settings && sleeping && live.model == desired.model {
        return Decision::Defer;
    }
    Decision::Restart
}

#[derive(Debug, Clone, Copy, Default)]
pub(super) struct PhaseInputs {
    pub enabled: bool,
    pub starting: bool,
    pub alive: bool,
    pub waking: bool,
    pub sleeping: bool,
    pub has_error: bool,
}

/// "Disabled" only when nothing is running: a live or loading server
/// while the switch is off still shows what it's doing (it holds memory).
pub(super) fn phase_for(input: PhaseInputs) -> Phase {
    if input.starting {
        return Phase::Loading;
    }
    if !input.alive {
        return if !input.enabled {
            Phase::Disabled
        } else if input.has_error {
            Phase::Error
        } else {
            Phase::Stopped
        };
    }
    if input.waking {
        return Phase::Loading;
    }
    if input.sleeping {
        return Phase::Sleeping;
    }
    if input.has_error {
        return Phase::Error;
    }
    Phase::Ready
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(model: &str, ctx: u32, idle: u32) -> LaunchConfig {
        LaunchConfig {
            model: model.into(),
            context_tokens: ctx,
            thinking: false,
            idle_sleep_minutes: idle,
            cache_ram_mib: 0,
            chat_state_on_disk: false,
        }
    }

    #[test]
    fn same_config_is_reused() {
        let c = config("/a", 32_768, 5);
        for policy in [RestartPolicy::Agent, RestartPolicy::Settings] {
            assert_eq!(decide(&c, &c, true, 3, policy), Decision::Reuse);
        }
    }

    #[test]
    fn model_switch_never_restarts_a_busy_server() {
        let live = config("/a", 32_768, 5);
        let desired = config("/b", 32_768, 5);
        assert_eq!(
            decide(&live, &desired, false, 2, RestartPolicy::Settings),
            Decision::Defer
        );
        assert_eq!(
            decide(&live, &desired, false, 2, RestartPolicy::Agent),
            Decision::Conflict {
                live_model: "/a".into(),
                active_turns: 2
            }
        );
        // Free: switch.
        for policy in [RestartPolicy::Agent, RestartPolicy::Settings] {
            assert_eq!(decide(&live, &desired, true, 0, policy), Decision::Restart);
        }
    }

    #[test]
    fn setting_change_never_interrupts_turns() {
        let live = config("/a", 32_768, 5);
        let desired = config("/a", 65_536, 5);
        for policy in [RestartPolicy::Agent, RestartPolicy::Settings] {
            assert_eq!(decide(&live, &desired, false, 1, policy), Decision::Defer);
        }
    }

    #[test]
    fn clearing_the_model_stops_only_when_free() {
        let live = config("/a", 32_768, 5);
        let desired = config("", 32_768, 5);
        assert_eq!(
            decide(&live, &desired, false, 1, RestartPolicy::Settings),
            Decision::Defer
        );
        assert_eq!(
            decide(&live, &desired, false, 0, RestartPolicy::Settings),
            Decision::Stop
        );
    }

    #[test]
    fn sleeping_model_is_not_reloaded_just_for_a_setting() {
        let live = config("/a", 32_768, 5);
        let desired = config("/a", 32_768, 10);
        assert_eq!(
            decide(&live, &desired, true, 0, RestartPolicy::Settings),
            Decision::Defer
        );
        assert_eq!(
            decide(&live, &desired, true, 0, RestartPolicy::Agent),
            Decision::Restart
        );
        assert_eq!(
            decide(&live, &desired, false, 0, RestartPolicy::Settings),
            Decision::Restart
        );
    }

    #[test]
    fn phases() {
        let base = PhaseInputs {
            enabled: true,
            alive: true,
            ..PhaseInputs::default()
        };
        let with = |f: fn(&mut PhaseInputs)| {
            let mut input = base;
            f(&mut input);
            phase_for(input)
        };
        assert_eq!(phase_for(base), Phase::Ready);
        assert_eq!(with(|i| i.sleeping = true), Phase::Sleeping);
        assert_eq!(
            with(|i| {
                i.sleeping = true;
                i.waking = true;
            }),
            Phase::Loading
        );
        assert_eq!(
            with(|i| {
                i.starting = true;
                i.alive = false;
            }),
            Phase::Loading
        );
        assert_eq!(with(|i| i.alive = false), Phase::Stopped);
        assert_eq!(
            with(|i| {
                i.alive = false;
                i.has_error = true;
            }),
            Phase::Error
        );
        assert_eq!(with(|i| i.has_error = true), Phase::Error);
        assert_eq!(
            with(|i| {
                i.alive = false;
                i.enabled = false;
            }),
            Phase::Disabled
        );
    }

    #[test]
    fn switched_off_but_still_loaded_is_not_shown_as_disabled() {
        let input = PhaseInputs {
            enabled: false,
            alive: true,
            ..PhaseInputs::default()
        };
        assert_eq!(phase_for(input), Phase::Ready);
        let loading = PhaseInputs {
            enabled: false,
            starting: true,
            ..PhaseInputs::default()
        };
        assert_eq!(phase_for(loading), Phase::Loading);
    }
}
