//! The manager's side effects behind one seam: reading/writing settings,
//! launching a server, probing it. Production uses [`RealHost`]; race
//! tests swap in a fake that launches a placeholder process instantly.

use std::{
    path::{Path, PathBuf},
    sync::{atomic::AtomicBool, Arc, Mutex},
    time::Duration,
};

use anyhow::Result;

use super::super::{
    chat_state::{self, Identity, IdentityInputs},
    gguf,
    launch::{self, LaunchConfig},
    server,
    settings::{self, Settings},
    thinking::ThinkingKwargs,
    GPU_LAYERS, LOG_TAG,
};
use super::{
    monitor,
    runtime::{LiveServer, PropsSnapshot},
    slot_http::{self, SlotAction, SlotIo, SlotSnapshot},
};

/// A freshly launched (and loaded) server.
pub(super) struct Launched {
    pub instance: server::ServerInstance,
    pub no_thinking_kwargs: serde_json::Value,
}

pub(super) trait Host: Send + Sync + 'static {
    fn settings(&self) -> Settings;
    fn set_model(&self, path: &str) -> Result<()>;
    fn desired(&self, settings: &Settings) -> LaunchConfig;
    /// Spawn and wait until the weights are loaded. Blocking.
    /// `cancel` set = give up promptly (see `Manager::cancel_loading`).
    fn launch(&self, config: &LaunchConfig, cancel: &Arc<AtomicBool>) -> Result<Launched>;
    /// Background helpers for a new server (warmup, monitor).
    fn attach(&self, live: &LiveServer, last_error: Arc<Mutex<Option<String>>>);
    /// `GET /props` — never wakes the model.
    fn probe(&self, endpoint: &str, token: &str) -> Result<PropsSnapshot>;
    /// Ask a sleeping model to reload, without blocking.
    fn wake(&self, endpoint: &str, token: &str);
    /// `GET /slots` — wakes a sleeping model; only call on an awake one.
    fn slots(&self, endpoint: &str, token: &str) -> Result<SlotSnapshot>;
    /// Save / restore slot 0 to / from `filename` in the chat-state dir,
    /// giving up after `timeout`.
    fn slot_io(
        &self,
        endpoint: &str,
        token: &str,
        action: SlotAction,
        filename: &str,
        timeout: Duration,
    ) -> Result<SlotIo>;
    /// Where chat state lives (`--slot-save-path`).
    fn chat_state_dir(&self) -> PathBuf;
    /// What a saved state made under `config` is valid for.
    fn identity(&self, config: &LaunchConfig) -> Identity;
    /// Free bytes on the volume holding `dir`.
    fn free_bytes(&self, dir: &Path) -> Option<u64>;
    /// KV-cache bytes per token of `model` (save-size estimate).
    fn kv_bytes_per_token(&self, model: &str) -> u32;
}

pub(super) struct RealHost;

impl Host for RealHost {
    fn settings(&self) -> Settings {
        settings::load_settings()
    }

    fn set_model(&self, path: &str) -> Result<()> {
        settings::set_active_model_path(path.to_string())
    }

    fn desired(&self, settings: &Settings) -> LaunchConfig {
        LaunchConfig::desired(settings)
    }

    fn launch(&self, config: &LaunchConfig, cancel: &Arc<AtomicBool>) -> Result<Launched> {
        let kwargs = ThinkingKwargs::for_model(&config.model);
        let data_dir = crate::data_dir::data_dir()?.join("local-llm");
        let slot_dir = self.chat_state_dir();
        if config.chat_state_on_disk {
            std::fs::create_dir_all(&slot_dir)?;
        }
        let instance = server::spawn(server::SpawnArgs {
            llama_args: launch::server_args(config, &kwargs, &slot_dir)?,
            pid_path: data_dir.join("server.pid"),
            hf_home: data_dir.join("hf"),
            logs_dir: data_dir.join("logs"),
            log_tag: LOG_TAG,
            cancel: Arc::clone(cancel),
        })?;
        Ok(Launched {
            instance,
            no_thinking_kwargs: kwargs.off,
        })
    }

    fn attach(&self, live: &LiveServer, last_error: Arc<Mutex<Option<String>>>) {
        let endpoint = live.endpoint();
        let token = live.instance.token.clone();
        monitor::spawn_warmup(endpoint.clone(), token.clone(), Arc::clone(&last_error));
        monitor::spawn_monitor(endpoint, token, Arc::clone(&live.runtime), last_error);
    }

    fn probe(&self, endpoint: &str, token: &str) -> Result<PropsSnapshot> {
        let client = monitor::client(std::time::Duration::from_secs(2))?;
        monitor::probe_props(&client, endpoint, token)
    }

    fn wake(&self, endpoint: &str, token: &str) {
        monitor::spawn_wake(
            endpoint.to_string(),
            token.to_string(),
            super::super::ready::READY_TIMEOUT,
        );
    }

    fn slots(&self, endpoint: &str, token: &str) -> Result<SlotSnapshot> {
        let client = monitor::client(Duration::from_secs(5))?;
        slot_http::fetch_slots(&client, endpoint, token)
    }

    fn slot_io(
        &self,
        endpoint: &str,
        token: &str,
        action: SlotAction,
        filename: &str,
        timeout: Duration,
    ) -> Result<SlotIo> {
        let client = monitor::client(timeout)?;
        slot_http::slot_action(&client, endpoint, token, action, filename)
    }

    fn chat_state_dir(&self) -> PathBuf {
        chat_state::dir().unwrap_or_else(|_| std::env::temp_dir().join("helmor-chat-state"))
    }

    fn identity(&self, config: &LaunchConfig) -> Identity {
        let kwargs = ThinkingKwargs::for_model(&config.model);
        let runtime = server::resolve_llama_server_path().ok();
        Identity::new(IdentityInputs {
            files: &launch::loaded_files(&config.model),
            context_tokens: config.context_tokens,
            thinking: config.thinking,
            template_kwargs: kwargs.get(config.thinking).to_string(),
            gpu_layers: GPU_LAYERS,
            runtime: runtime.as_deref(),
        })
    }

    fn free_bytes(&self, dir: &Path) -> Option<u64> {
        chat_state::free_bytes(dir)
    }

    fn kv_bytes_per_token(&self, model: &str) -> u32 {
        gguf::read_metadata(Path::new(model.trim())).map_or(0, |m| m.kv_bytes_per_token())
    }
}
