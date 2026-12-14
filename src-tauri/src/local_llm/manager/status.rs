//! Read-only views of the manager: the status the panel polls and the
//! small accessors chat/title code uses. Never takes the lifecycle lock,
//! so the UI stays live during a slow load.

use std::sync::atomic::Ordering;

use super::super::{
    context::resolve_context_for_path,
    server,
    settings::{normalize_model, Endpoint, Status},
    thinking::ThinkingKwargs,
    API_MODEL, GPU_LAYERS, REASONING_MODE,
};
use super::{
    policy::{phase_for, PhaseInputs},
    Manager,
};

impl Manager {
    pub fn status(&self) -> Status {
        let settings = self.host.settings();
        let runtime_path = server::resolve_llama_server_path().ok();
        let desired = self.host.desired(&settings);
        let starting = *self.starting.lock().unwrap_or_else(|p| p.into_inner());
        let last_error = self
            .last_error
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        let live = self.with_live_server(|s| {
            (
                s.endpoint(),
                s.config.clone(),
                s.runtime.is_sleeping(),
                s.runtime.live_context_tokens(),
                s.runtime.active_turns(),
            )
        });
        let running = live.is_some();
        let phase = phase_for(PhaseInputs {
            enabled: settings.enabled,
            starting,
            alive: running,
            waking: self.waking.load(Ordering::SeqCst) > 0,
            sleeping: live.as_ref().is_some_and(|l| l.2),
            has_error: last_error.is_some(),
        });
        Status {
            enabled: settings.enabled,
            runtime_found: runtime_path.is_some(),
            runtime_path: runtime_path.map(|path| path.display().to_string()),
            phase,
            starting,
            running,
            model: desired.model.clone(),
            api_model: API_MODEL.to_string(),
            context_size: desired.context_tokens,
            live_context_size: live.as_ref().and_then(|l| l.3),
            live_model: live.as_ref().map(|l| l.1.model.clone()),
            live_idle_sleep_minutes: live.as_ref().map(|l| l.1.idle_sleep_minutes),
            live_prompt_cache_mib: live.as_ref().map(|l| l.1.cache_ram_mib),
            pending_restart: live.as_ref().is_some_and(|l| l.1 != desired),
            active_turns: live.as_ref().map_or(0, |l| l.4),
            gpu_layers: GPU_LAYERS.parse().unwrap_or(99),
            reasoning_mode: REASONING_MODE.to_string(),
            endpoint: live.map(|l| l.0),
            last_error,
        }
    }

    /// Connection params for the running server — `None` while stopped
    /// / starting / crashed. A sleeping server still returns its
    /// endpoint: llama.cpp reloads the model on the next request.
    pub fn endpoint(&self) -> Option<Endpoint> {
        self.with_live_server(|s| Endpoint {
            url: s.endpoint(),
            token: s.instance.token.clone(),
            api_model: API_MODEL.to_string(),
        })
    }

    /// Runtime `-c` value (tokens) the model is serving with: the live
    /// server's when one is running, else what the next launch would use.
    /// `0` when no model is selected.
    pub fn current_context_tokens(&self) -> u32 {
        if let Some(live) = self.with_live_server(|s| s.config.context_tokens) {
            return live;
        }
        let model_path = normalize_model(&self.host.settings().model);
        if model_path.is_empty() {
            return 0;
        }
        resolve_context_for_path(&model_path)
    }

    /// Thinking-off kwargs for the running model; template defaults before
    /// the first start.
    pub(in super::super) fn server_no_thinking_kwargs(&self) -> serde_json::Value {
        self.with_live_server(|s| s.no_thinking_kwargs.clone())
            .filter(|kwargs| !kwargs.is_null())
            .unwrap_or_else(|| ThinkingKwargs::default().off)
    }
}
