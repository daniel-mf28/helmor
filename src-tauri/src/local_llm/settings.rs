//! Persisted Local LLM settings + the shapes the manager reports back
//! to the frontend.
//!
//! Every write goes through [`mutate_settings`]: one process-wide lock
//! around read → modify → write, so the panel, the context Apply button,
//! catalog activation and the composer's model picker can't overwrite each
//! other's fields with a stale copy.

use std::sync::Mutex;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

use super::SETTINGS_KEY;

/// Idle-sleep choices offered in Settings (minutes). `0` = never sleep.
pub const IDLE_SLEEP_CHOICES: &[u32] = &[0, 2, 5, 10, 30];
/// Default for new installs and for settings saved before the option existed.
pub const DEFAULT_IDLE_SLEEP_MINUTES: u32 = 5;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default)]
    pub enabled: bool,
    /// Absolute path to a `.gguf` on disk. Empty = no model selected.
    #[serde(default)]
    pub model: String,
    #[serde(default = "default_true")]
    pub auto_start: bool,
    /// Per-entry runtime context overrides (`-c` value). Keyed by
    /// catalog entry id, or `custom:<absolute-path>` for user GGUFs.
    /// Absent entry = use the hardware-aware default. Only the backend
    /// writes this map (see `context::set_context_override`).
    #[serde(default)]
    pub context_overrides: std::collections::HashMap<String, u32>,
    /// Let the model reason before answering (slower, smarter). Its
    /// reasoning is returned separately and shown as collapsible thinking.
    #[serde(default)]
    pub thinking: bool,
    /// Local agent turns in a project workspace read that project's
    /// instruction files (CLAUDE.md). Plain chats never do.
    #[serde(default = "default_true")]
    pub read_project_instructions: bool,
    /// Unload the model (weights + chat memory) after this many idle
    /// minutes; the server stays up and reloads on the next request.
    /// `0` = keep it loaded.
    #[serde(default = "default_idle_sleep_minutes")]
    pub idle_sleep_minutes: u32,
    /// Keep each local chat's model memory on disk between turns so a
    /// long chat doesn't re-read itself after idle unload or a restart.
    /// Off by default: files can be gigabytes (see `chat_state`).
    #[serde(default)]
    pub chat_state_on_disk: bool,
    /// Bumped on every save. The UI ignores any copy older than the one it
    /// holds, so an out-of-order reload or save reply can't bring back
    /// values the user already changed.
    #[serde(default)]
    pub revision: u64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: false,
            model: String::new(),
            auto_start: true,
            context_overrides: std::collections::HashMap::new(),
            thinking: false,
            read_project_instructions: true,
            idle_sleep_minutes: DEFAULT_IDLE_SLEEP_MINUTES,
            chat_state_on_disk: false,
            revision: 0,
        }
    }
}

/// Field-level update from the settings panel. Absent fields are left
/// alone. `context_overrides` is deliberately not patchable here.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPatch {
    pub enabled: Option<bool>,
    pub model: Option<String>,
    pub auto_start: Option<bool>,
    pub thinking: Option<bool>,
    pub read_project_instructions: Option<bool>,
    pub idle_sleep_minutes: Option<u32>,
    pub chat_state_on_disk: Option<bool>,
}

impl SettingsPatch {
    /// Apply onto `settings`, rejecting values the UI never offers.
    pub fn apply(&self, settings: &mut Settings) -> Result<()> {
        if let Some(minutes) = self.idle_sleep_minutes {
            if !IDLE_SLEEP_CHOICES.contains(&minutes) {
                anyhow::bail!("Unsupported idle unload time: {minutes} minutes");
            }
            settings.idle_sleep_minutes = minutes;
        }
        if let Some(enabled) = self.enabled {
            settings.enabled = enabled;
        }
        if let Some(model) = &self.model {
            settings.model = normalize_model(model);
        }
        if let Some(auto_start) = self.auto_start {
            settings.auto_start = auto_start;
        }
        if let Some(thinking) = self.thinking {
            settings.thinking = thinking;
        }
        if let Some(read) = self.read_project_instructions {
            settings.read_project_instructions = read;
        }
        if let Some(on) = self.chat_state_on_disk {
            settings.chat_state_on_disk = on;
        }
        Ok(())
    }
}

/// Connection params for the running `llama-server`. The Voice Pilot
/// frontend POSTs OpenAI-style chat completions directly at this URL.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Endpoint {
    pub url: String,
    pub token: String,
    pub api_model: String,
}

/// What the model runtime is doing right now, as the user should read it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    /// Local LLM switched off in Settings.
    Disabled,
    /// On, but no server process (never started, stopped, or crashed).
    Stopped,
    /// Weights are being read into memory (first start or waking up).
    Loading,
    /// Server is up, model unloaded after the idle timeout.
    Sleeping,
    /// Model in memory and answering.
    Ready,
    /// Server is up but its last start / warmup / health check failed.
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub enabled: bool,
    pub runtime_found: bool,
    pub runtime_path: Option<String>,
    pub phase: Phase,
    /// Server process starting (kept for older callers; see `phase`).
    pub starting: bool,
    /// Server process alive — NOT "model loaded" (see `phase`).
    pub running: bool,
    pub model: String,
    pub api_model: String,
    /// Context window the saved settings ask for (next launch).
    pub context_size: u32,
    /// Context window the running server reported it allocated (`/props`).
    /// `None` until confirmed or when no server is running.
    pub live_context_size: Option<u32>,
    /// Model path the running server was launched with.
    pub live_model: Option<String>,
    /// Idle unload setting the running server was launched with (minutes,
    /// 0 = never). `None` when no server is running.
    pub live_idle_sleep_minutes: Option<u32>,
    /// Prompt-cache bound (MiB) the running server was launched with. This
    /// memory can stay in use while the model sleeps.
    pub live_prompt_cache_mib: Option<u32>,
    /// Saved settings differ from what the running server was launched
    /// with; they apply on the next (re)start.
    pub pending_restart: bool,
    /// Coding turns currently holding the model awake.
    pub active_turns: u32,
    pub gpu_layers: u32,
    pub reasoning_mode: String,
    pub endpoint: Option<String>,
    pub last_error: Option<String>,
}

pub fn load_settings() -> Settings {
    crate::settings::load_setting_json::<Settings>(SETTINGS_KEY)
        .ok()
        .flatten()
        .unwrap_or_default()
}

static WRITE_LOCK: Mutex<()> = Mutex::new(());

/// Serialized read-modify-write of `app.local_llm`. Returns the saved value.
pub fn mutate_settings(f: impl FnOnce(&mut Settings) -> Result<()>) -> Result<Settings> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut settings = load_settings();
    f(&mut settings)?;
    settings.revision = settings.revision.saturating_add(1);
    crate::settings::upsert_setting_json(SETTINGS_KEY, &settings)
        .context("save Local LLM settings")?;
    Ok(settings)
}

/// Apply a field-level patch and return the saved settings.
pub fn update_settings(patch: &SettingsPatch) -> Result<Settings> {
    mutate_settings(|settings| patch.apply(settings))
}

/// Switch the model the bundled `llama-server` should load. Caller is
/// responsible for restarting the server if it's running. Trims the
/// stored value so a trailing whitespace pasted by the user doesn't
/// leak into every downstream consumer (path comparison, GGUF inspect,
/// llama-server `--model` arg).
pub fn set_active_model_path(path: String) -> Result<()> {
    mutate_settings(|settings| {
        settings.model = normalize_model(&path);
        Ok(())
    })
    .context("persist Local LLM model selection")?;
    Ok(())
}

pub(super) fn normalize_model(model: &str) -> String {
    model.trim().to_string()
}

const fn default_true() -> bool {
    true
}

const fn default_idle_sleep_minutes() -> u32 {
    DEFAULT_IDLE_SLEEP_MINUTES
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_saved_settings_get_default_idle_sleep() {
        let parsed: Settings =
            serde_json::from_str(r#"{"enabled":true,"model":"/m.gguf"}"#).unwrap();
        assert_eq!(parsed.idle_sleep_minutes, DEFAULT_IDLE_SLEEP_MINUTES);
        assert!(parsed.auto_start);
        assert!(!parsed.chat_state_on_disk, "chat state on disk is opt-in");
    }

    #[test]
    fn never_sleep_round_trips() {
        let settings = Settings {
            idle_sleep_minutes: 0,
            ..Settings::default()
        };
        let json = serde_json::to_string(&settings).unwrap();
        let back: Settings = serde_json::from_str(&json).unwrap();
        assert_eq!(back.idle_sleep_minutes, 0);
    }

    #[test]
    fn patch_touches_only_given_fields_and_keeps_overrides() {
        let mut settings = Settings {
            enabled: true,
            model: "/a.gguf".into(),
            ..Settings::default()
        };
        settings
            .context_overrides
            .insert("custom:/a.gguf".into(), 65_536);
        let patch: SettingsPatch = serde_json::from_str(r#"{"thinking":true}"#).unwrap();
        patch.apply(&mut settings).unwrap();
        assert!(settings.thinking);
        assert!(settings.enabled);
        assert_eq!(settings.model, "/a.gguf");
        assert_eq!(
            settings.context_overrides.get("custom:/a.gguf"),
            Some(&65_536)
        );
    }

    #[test]
    fn patch_trims_model_and_rejects_odd_idle_values() {
        let mut settings = Settings::default();
        SettingsPatch {
            model: Some("  /x.gguf \n".into()),
            ..SettingsPatch::default()
        }
        .apply(&mut settings)
        .unwrap();
        assert_eq!(settings.model, "/x.gguf");
        let error = SettingsPatch {
            idle_sleep_minutes: Some(7),
            ..SettingsPatch::default()
        }
        .apply(&mut settings)
        .unwrap_err();
        assert!(error.to_string().contains("7"));
        assert_eq!(settings.idle_sleep_minutes, DEFAULT_IDLE_SLEEP_MINUTES);
    }

    /// Real SQLite round trip: field-level writers never clobber each
    /// other (the stale whole-object overwrite bug).
    #[test]
    fn writers_preserve_each_others_fields_in_the_db() {
        let _lock = crate::data_dir::TEST_ENV_LOCK
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let root = std::env::temp_dir().join(format!("helmor-test-llm-{}", uuid::Uuid::new_v4()));
        std::env::set_var("HELMOR_DATA_DIR", root.display().to_string());
        crate::data_dir::ensure_directory_structure().unwrap();
        let conn = rusqlite::Connection::open(crate::data_dir::db_path().unwrap()).unwrap();
        crate::schema::ensure_schema(&conn).unwrap();
        drop(conn);
        crate::models::db::init_pools().unwrap();

        mutate_settings(|s| {
            s.enabled = true;
            s.context_overrides.insert("custom:/a.gguf".into(), 65_536);
            Ok(())
        })
        .unwrap();
        set_active_model_path("  /a.gguf ".into()).unwrap();
        update_settings(&SettingsPatch {
            idle_sleep_minutes: Some(10),
            thinking: Some(true),
            ..SettingsPatch::default()
        })
        .unwrap();
        // A rejected patch writes nothing.
        assert!(update_settings(&SettingsPatch {
            idle_sleep_minutes: Some(3),
            enabled: Some(false),
            ..SettingsPatch::default()
        })
        .is_err());

        let saved = load_settings();
        std::env::remove_var("HELMOR_DATA_DIR");
        let _ = std::fs::remove_dir_all(&root);
        assert!(saved.enabled);
        assert_eq!(saved.model, "/a.gguf");
        assert!(saved.thinking);
        assert_eq!(saved.idle_sleep_minutes, 10);
        assert_eq!(saved.context_overrides.get("custom:/a.gguf"), Some(&65_536));
        // Three successful writes; the rejected one didn't count.
        assert_eq!(saved.revision, 3);
    }
}
