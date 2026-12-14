//! Every start / restart / stop decision runs here, under `start_lock`,
//! reading the canonical settings AFTER the lock is taken — so a request
//! queued behind a slow load acts on what the user wants now (e.g. never
//! loads a model after Local LLM was switched off), and a coding turn's
//! reservation is taken in the same locked step that picked its server.

use std::sync::{Arc, Mutex, MutexGuard};

use anyhow::Result;

use super::super::{chat_state::Store, launch::LaunchConfig, settings::normalize_model};
use super::{
    check_agent_context, idle_save,
    policy::{decide, Decision, RestartPolicy},
    runtime::{LiveServer, Runtime, TurnLease},
    Manager,
};

/// Who is asking for a server.
pub(super) enum Intent {
    /// Settings changed / Start pressed: start or apply only if enabled,
    /// never interrupt reserved turns or reload a sleeping model for it.
    Settings,
    /// Like `Settings`, but never starts a stopped server.
    SettingsIfRunning,
}

/// What a granted coding turn runs on.
pub(super) struct Granted {
    pub config: LaunchConfig,
    pub runtime: Arc<Runtime>,
    pub endpoint: String,
    pub token: String,
    pub lease: TurnLease,
    /// The turn's model pick changed the saved active model.
    pub model_changed: bool,
}

impl Manager {
    pub(super) fn lock_lifecycle(&self) -> MutexGuard<'_, ()> {
        self.start_lock.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Settings-driven start/apply. Returns whether a server is running.
    pub(super) fn settle(&self, intent: Intent) -> Result<bool> {
        let _guard = self.lock_lifecycle();
        let settings = self.host.settings();
        let live = self.live_snapshot();
        if !settings.enabled {
            // Off is off: a start queued before the switch flipped must
            // not load anything, and nothing should keep holding memory.
            if live.is_some() {
                self.save_before_kill(self.save_timing.kill_save, None);
                self.kill_server();
            }
            return Ok(false);
        }
        let desired = self.host.desired(&settings);
        let Some((live_config, sleeping, runtime)) = live else {
            if matches!(intent, Intent::SettingsIfRunning) || desired.model.is_empty() {
                return Ok(false);
            }
            self.launch(&desired)?;
            return Ok(true);
        };
        match decide(
            &live_config,
            &desired,
            sleeping,
            // A title in flight also holds off a settings restart (it's
            // short); a coding turn's own restart doesn't wait for it.
            runtime.active_turns() + runtime.background_requests(),
            RestartPolicy::Settings,
        ) {
            Decision::Reuse | Decision::Defer | Decision::Conflict { .. } => Ok(true),
            Decision::Stop => {
                self.save_before_kill(self.save_timing.kill_save, None);
                self.kill_server();
                Ok(false)
            }
            Decision::Restart => {
                self.save_before_kill(self.save_timing.kill_save, Some(&desired));
                self.kill_server();
                self.launch(&desired)?;
                Ok(true)
            }
        }
    }

    /// Pick (or start) the server for a coding turn and reserve it, all in
    /// one locked step. Errors are user-facing.
    pub(super) fn grant_turn(
        &self,
        requested_model: Option<&str>,
        session: Option<&str>,
    ) -> Result<Granted> {
        let _guard = self.lock_lifecycle();
        let mut settings = self.host.settings();
        if !settings.enabled {
            anyhow::bail!("Local LLM is turned off. Turn it on in Settings > Local LLM.");
        }
        let mut model_changed = false;
        if let Some(requested) = requested_model.map(normalize_model) {
            if requested != normalize_model(&settings.model) {
                if let Some((live, _, runtime)) = self.live_snapshot() {
                    let busy = runtime.active_turns();
                    if busy > 0 && live.model != requested {
                        anyhow::bail!(conflict_message(&live.model, &requested, busy));
                    }
                }
                self.host.set_model(&requested)?;
                settings = self.host.settings();
                model_changed = true;
            }
        }
        if normalize_model(&settings.model).is_empty() {
            anyhow::bail!("No local model selected. Choose one in Settings > Local LLM.");
        }
        let desired = self.host.desired(&settings);
        let runtime = match self.live_snapshot() {
            Some((live_config, sleeping, runtime)) => match decide(
                &live_config,
                &desired,
                sleeping,
                runtime.active_turns(),
                RestartPolicy::Agent,
            ) {
                Decision::Reuse | Decision::Defer => runtime,
                Decision::Conflict {
                    live_model,
                    active_turns,
                } => anyhow::bail!(conflict_message(&live_model, &desired.model, active_turns)),
                Decision::Restart | Decision::Stop => {
                    check_agent_context(desired.context_tokens)?;
                    self.save_before_kill(self.save_timing.kill_save, Some(&desired));
                    self.kill_server();
                    self.launch(&desired)?
                }
            },
            None => {
                check_agent_context(desired.context_tokens)?;
                self.launch(&desired)?
            }
        };
        let (config, endpoint, token) = self
            .with_live_server(|s| (s.config.clone(), s.endpoint(), s.instance.token.clone()))
            .ok_or_else(|| anyhow::anyhow!("The local model stopped while starting."))?;
        check_agent_context(config.context_tokens)?;
        // From here on no background title is admitted on this server
        // (checked under this same lock in `background.rs`).
        runtime
            .chat_used
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let lease = TurnLease::acquire_for(&runtime, session);
        runtime
            .turn_epoch
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        runtime.mark_busy();
        if runtime.active_turns() > 1 {
            // Overlapping turns share the one slot: whose conversation it
            // ends up holding is unknown.
            runtime.set_owner(None);
        }
        Ok(Granted {
            config,
            runtime,
            endpoint,
            token,
            lease,
            model_changed,
        })
    }

    /// Explicit user Stop / app quit. Ends running turns too; an idle
    /// chat's state is saved first, within `budget`.
    pub(super) fn stop_now(&self, budget: std::time::Duration) {
        let _guard = self.lock_lifecycle();
        self.save_before_kill(budget, None);
        self.kill_server();
        *self.last_error.lock().unwrap_or_else(|p| p.into_inner()) = None;
    }

    /// `(live config, sleeping, runtime)` of the running server.
    pub(super) fn live_snapshot(&self) -> Option<(LaunchConfig, bool, Arc<Runtime>)> {
        self.with_live_server(|s| {
            (
                s.config.clone(),
                s.runtime.is_sleeping(),
                Arc::clone(&s.runtime),
            )
        })
    }

    /// Spawn + load `config` (caller holds the lifecycle lock).
    fn launch(&self, config: &LaunchConfig) -> Result<Arc<Runtime>> {
        let _starting = StartingFlag::new(&self.starting);
        // A cancel aimed at an earlier load doesn't apply to this one.
        self.launch_cancel
            .store(false, std::sync::atomic::Ordering::SeqCst);
        let launched = self
            .host
            .launch(config, &self.launch_cancel)
            .inspect_err(|error| {
                // Switched off mid-load is not an error to show.
                let cancelled = self.launch_cancel.load(std::sync::atomic::Ordering::SeqCst);
                *self.last_error.lock().unwrap_or_else(|p| p.into_inner()) =
                    (!cancelled).then(|| format!("{error:#}"));
            })?;
        let live = LiveServer {
            instance: launched.instance,
            config: config.clone(),
            runtime: Arc::new(Runtime::default()),
            no_thinking_kwargs: launched.no_thinking_kwargs,
        };
        let runtime = Arc::clone(&live.runtime);
        if config.chat_state_on_disk {
            // Files saved for another model / window / build are useless.
            let identity = self.host.identity(config);
            Store::new(self.host.chat_state_dir()).sweep(Some(&identity));
        }
        *self.last_error.lock().unwrap_or_else(|p| p.into_inner()) = None;
        self.host.attach(&live, Arc::clone(&self.last_error));
        *self.server.lock().unwrap_or_else(|p| p.into_inner()) = Some(live);
        if let Some(target) = self.live_save_target() {
            idle_save::spawn(target, self.save_timing);
        }
        Ok(runtime)
    }

    /// Drop the current server (`ServerInstance::drop` kills the child).
    /// Caller holds the lifecycle lock, or the manager is being dropped.
    pub(super) fn kill_server(&self) {
        let _ = self.server.lock().unwrap_or_else(|p| p.into_inner()).take();
    }
}

fn conflict_message(live: &str, wanted: &str, busy: u32) -> String {
    let name = |p: &str| {
        std::path::Path::new(p)
            .file_name()
            .map_or_else(|| p.to_string(), |n| n.to_string_lossy().into_owned())
    };
    let chats = if busy == 1 {
        "Another chat is".to_string()
    } else {
        format!("{busy} other chats are")
    };
    format!(
        "{chats} still using the local model {}. Wait for it to finish (or stop it) before switching this chat to {}.",
        name(live),
        name(wanted)
    )
}

struct StartingFlag<'a> {
    starting: &'a Mutex<bool>,
}

impl<'a> StartingFlag<'a> {
    fn new(starting: &'a Mutex<bool>) -> Self {
        *starting.lock().unwrap_or_else(|p| p.into_inner()) = true;
        Self { starting }
    }
}

impl Drop for StartingFlag<'_> {
    fn drop(&mut self) {
        *self.starting.lock().unwrap_or_else(|p| p.into_inner()) = false;
    }
}
