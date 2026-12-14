//! Commands that change what the local model runtime should be doing:
//! settings writes (field-level), model selection, context size, start /
//! stop. Every settings write publishes `SettingsChanged` so the panel
//! re-reads the canonical (revisioned) value; every start / apply goes
//! through the manager, which re-reads settings under its lifecycle lock.

use anyhow::Context as _;
use tauri::{AppHandle, Manager};

use crate::{
    commands::common::{run_blocking, CmdResult},
    data_dir, local_llm,
};

/// Persist a per-model `-c` (runtime context tokens) override. The
/// value is clamped to `[4096, trained max]` and removed if it equals the
/// hardware default. Publishes `SettingsChanged` so the panel re-reads
/// the canonical value, then applies it to a running server in the
/// background — immediately when the model is loaded and idle, otherwise
/// on next use (never mid-turn, never by reloading a sleeping model).
#[tauri::command]
pub async fn set_local_llm_context_override(
    app: AppHandle,
    entry_id: String,
    context_tokens: u32,
) -> CmdResult<local_llm::Status> {
    run_blocking(move || {
        local_llm::set_context_override(&entry_id, context_tokens)?;
        publish_settings_changed(&app);
        apply_in_background(&app, "context override");
        Ok(app.state::<local_llm::Manager>().status())
    })
    .await
}

/// Switch the bundled llama-server over to the GGUF managed by the
/// given catalog entry. File must already be downloaded. Fires a
/// (re)start when Local LLM is enabled so the new model loads right
/// away; the UI's polled status query surfaces Loading → Ready.
#[tauri::command]
pub async fn activate_local_llm_model(
    app: AppHandle,
    entry_id: String,
) -> CmdResult<local_llm::Status> {
    run_blocking(move || {
        let entry = local_llm::catalog::catalog()
            .into_iter()
            .find(|e| e.id == entry_id)
            .with_context(|| format!("unknown catalog entry id: {entry_id}"))?;
        let first_file = entry.files.first().context("catalog entry has no files")?;
        let path = data_dir::local_llm_models_dir()?.join(first_file);
        if !path.exists() {
            anyhow::bail!("model file not yet downloaded: {}", path.display());
        }
        local_llm::set_active_model_path(path.display().to_string())?;
        publish_settings_changed(&app);
        start_in_background(&app, "activate_local_llm_model");
        Ok(app.state::<local_llm::Manager>().status())
    })
    .await
}

/// Validate, save and (when Local LLM is on) load a model by path — the
/// Custom model path field and the "On this Mac" picker. Validation runs
/// BEFORE anything is saved, and the start reads the value just saved,
/// so a typo can't replace a working model and a start can't race the
/// save.
#[tauri::command]
pub async fn select_local_llm_model(app: AppHandle, path: String) -> CmdResult<local_llm::Status> {
    run_blocking(move || {
        let trimmed = path.trim().to_string();
        if !trimmed.is_empty() {
            validate_model_path(std::path::Path::new(&trimmed))?;
        }
        local_llm::set_active_model_path(trimmed.clone())?;
        publish_settings_changed(&app);
        // Cleared → stop once no chat is using it; new path → load it
        // (deferred while chats run). The manager re-reads settings and
        // the on/off switch under its lifecycle lock.
        if trimmed.is_empty() {
            apply_in_background(&app, "select_local_llm_model (cleared)");
        } else {
            start_in_background(&app, "select_local_llm_model");
        }
        Ok(app.state::<local_llm::Manager>().status())
    })
    .await
}

fn validate_model_path(path: &std::path::Path) -> anyhow::Result<()> {
    let is_gguf = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("gguf"));
    if !is_gguf {
        anyhow::bail!("Not a .gguf file: {}", path.display());
    }
    if !path.is_file() {
        anyhow::bail!("File not found: {}", path.display());
    }
    local_llm::gguf::read_metadata(path)
        .with_context(|| format!("Can't read this model file: {}", path.display()))?;
    Ok(())
}

/// Field-level update of Local LLM settings (toggle, thinking, project
/// instructions, idle unload). Never touches the model path or context
/// overrides unless asked, so a stale panel can't overwrite them.
/// Side effects run after the save: off → stop; on → start; launch-time
/// changes (thinking, idle unload, chat state on disk) → apply to a
/// running server. Chat state switched off → its files are deleted.
#[tauri::command]
pub async fn update_local_llm_settings(
    app: AppHandle,
    patch: local_llm::SettingsPatch,
) -> CmdResult<local_llm::Settings> {
    run_blocking(move || {
        let before = local_llm::load_settings();
        let after = local_llm::update_settings(&patch)?;
        publish_settings_changed(&app);
        if before.chat_state_on_disk && !after.chat_state_on_disk {
            // Give the disk space back right away.
            local_llm::chat_state::clear_all();
        }
        if before.enabled && !after.enabled {
            // Don't wait behind a model load: abandon it now, reply now,
            // and let the lifecycle (which re-reads the switch) stop
            // whatever is running.
            app.state::<local_llm::Manager>().cancel_loading();
            start_in_background(&app, "update_local_llm_settings (disabled)");
        } else if !before.enabled && after.enabled {
            if !after.model.trim().is_empty() {
                start_in_background(&app, "update_local_llm_settings (enabled)");
            }
        } else if after.enabled
            && (before.thinking != after.thinking
                || before.idle_sleep_minutes != after.idle_sleep_minutes
                || before.chat_state_on_disk != after.chat_state_on_disk)
        {
            apply_in_background(&app, "launch setting change");
        }
        Ok(after)
    })
    .await
}

fn publish_settings_changed(app: &AppHandle) {
    crate::ui_sync::publish(
        app,
        crate::ui_sync::UiMutationEvent::SettingsChanged {
            key: Some(LOCAL_LLM_SETTINGS_KEY.to_string()),
        },
    );
}

const LOCAL_LLM_SETTINGS_KEY: &str = "app.local_llm";

fn start_in_background(app: &AppHandle, reason: &'static str) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = app.state::<local_llm::Manager>().start() {
            tracing::warn!(error = %format!("{error:#}"), reason, "Local LLM start failed");
        }
    });
}

fn apply_in_background(app: &AppHandle, reason: &'static str) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = app.state::<local_llm::Manager>().apply_settings_change() {
            tracing::warn!(error = %format!("{error:#}"), reason, "Local LLM restart failed");
        }
    });
}

#[tauri::command]
pub async fn start_local_llm(app: AppHandle) -> CmdResult<local_llm::Status> {
    run_blocking(move || {
        let manager = app.state::<local_llm::Manager>();
        manager.start()
    })
    .await
}

#[tauri::command]
pub async fn stop_local_llm(app: AppHandle) -> CmdResult<()> {
    run_blocking(move || {
        let manager = app.state::<local_llm::Manager>();
        manager.stop();
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_path_validation_rejects_before_saving() {
        let dir = tempfile::tempdir().unwrap();
        let txt = dir.path().join("notes.txt");
        std::fs::write(&txt, "x").unwrap();
        assert!(validate_model_path(&txt)
            .unwrap_err()
            .to_string()
            .contains("Not a .gguf"));
        let missing = dir.path().join("missing.gguf");
        assert!(validate_model_path(&missing)
            .unwrap_err()
            .to_string()
            .contains("File not found"));
        let junk = dir.path().join("junk.GGUF");
        std::fs::write(&junk, "not a gguf").unwrap();
        assert!(format!("{:#}", validate_model_path(&junk).unwrap_err())
            .contains("Can't read this model file"));
    }
}
