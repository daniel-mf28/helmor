use anyhow::Context as _;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

use crate::{
    commands::common::{run_blocking, CmdResult},
    data_dir, downloads, local_llm,
};

#[tauri::command]
pub async fn get_local_llm_status(
    manager: State<'_, local_llm::Manager>,
) -> CmdResult<local_llm::Status> {
    Ok(manager.status())
}

/// Read-only curated catalog of supported GGUF models.
#[tauri::command]
pub async fn list_local_llm_catalog() -> CmdResult<Vec<local_llm::CatalogEntry>> {
    Ok(local_llm::catalog::catalog())
}

/// A GGUF already on disk (Helmor's models folder or LM Studio's).
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredLocalModel {
    pub path: String,
    pub name: String,
    pub bytes: u64,
}

/// Every chat GGUF found on disk, for the settings dropdown.
#[tauri::command]
pub async fn list_local_llm_discovered_models() -> CmdResult<Vec<DiscoveredLocalModel>> {
    run_blocking(|| {
        Ok(local_llm::discover::discover_models()
            .into_iter()
            .map(|path| DiscoveredLocalModel {
                name: path
                    .file_stem()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                bytes: std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
                path: path.display().to_string(),
            })
            .collect())
    })
    .await
}

/// Inspect an arbitrary `.gguf` file on disk and return its trained
/// context window, chat-memory cost per token and the memory budget on
/// this Mac. The settings panel calls this for the user's Custom model
/// path so the context slider can render real limits.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInspection {
    pub architecture: String,
    pub name: Option<String>,
    pub context_length: u32,
    pub kv_bytes_per_token: u32,
    /// Bytes the launch loads: every weight shard plus a vision projector.
    pub model_bytes: u64,
    /// Pre-computed default with the current hardware, ready to drop
    /// straight into the slider as the "Reset" target.
    pub default_context_tokens: u32,
    /// Estimate inputs, so the panel shows the same math the default uses.
    pub budget: local_llm::MemoryBudget,
    /// `false` when even the smallest context doesn't fit beside the
    /// weights with the system reserve intact (the default is then just
    /// the floor, not a promise).
    pub fits_min_context: bool,
}

#[tauri::command]
pub async fn inspect_local_llm_model(path: String) -> CmdResult<ModelInspection> {
    run_blocking(move || {
        // Users routinely paste paths with stray whitespace (drag-drop on
        // some terminals, copy from a quoted log line, …). Trim once
        // here so every downstream check (extension sniff, exists, magic)
        // sees the canonical form.
        let trimmed = path.trim();
        if trimmed.is_empty() {
            anyhow::bail!("Model path is empty");
        }
        build_inspection(std::path::Path::new(trimmed))
    })
    .await
}

/// Same inspection as `inspect_local_llm_model`, but keyed by catalog
/// entry id — the panel uses this to read real GGUF metadata for an
/// already-downloaded catalog model. Returns `None` when the file isn't
/// downloaded yet (so the panel falls back to the catalog estimate).
/// A parse error still bubbles up so the user sees the actual reason.
#[tauri::command]
pub async fn inspect_local_llm_catalog_entry(
    entry_id: String,
) -> CmdResult<Option<ModelInspection>> {
    run_blocking(move || {
        let entry = local_llm::catalog::catalog()
            .into_iter()
            .find(|e| e.id == entry_id)
            .with_context(|| format!("unknown catalog entry id: {entry_id}"))?;
        let first_file = entry.files.first().context("catalog entry has no files")?;
        let path = data_dir::local_llm_models_dir()?.join(first_file);
        if !path.exists() {
            return Ok(None);
        }
        Ok(Some(build_inspection(&path)?))
    })
    .await
}

fn build_inspection(path: &std::path::Path) -> anyhow::Result<ModelInspection> {
    let meta = local_llm::gguf::read_metadata(path)?;
    let budget = local_llm::budget_for(&meta, path);
    Ok(ModelInspection {
        architecture: meta.architecture.clone(),
        name: meta.name.clone(),
        context_length: meta.context_length,
        kv_bytes_per_token: meta.kv_bytes_per_token(),
        model_bytes: budget.weight_bytes,
        default_context_tokens: local_llm::default_context_for_path(&meta, path),
        fits_min_context: budget.fits(local_llm::MIN_CONTEXT_TOKENS),
        budget,
    })
}

/// Local-machine snapshot — CPU brand, total RAM, OS version, arch,
/// and the catalog entry id we'd recommend for this RAM tier.
#[tauri::command]
pub async fn detect_local_llm_hardware() -> CmdResult<local_llm::HardwareSnapshot> {
    Ok(local_llm::hardware::detect())
}

/// Subscribe to per-entry download status events and return the
/// initial snapshot in one round-trip.
#[tauri::command]
pub async fn subscribe_local_llm_downloads(
    manager: State<'_, downloads::DownloadsManager>,
    on_event: Channel<downloads::AssetEvent>,
) -> CmdResult<Vec<downloads::AssetStatus>> {
    Ok(manager.subscribe(on_event))
}

/// Read-only snapshot — used to bootstrap a panel that already has a
/// subscription, or just to debug from devtools.
#[tauri::command]
pub async fn list_local_llm_downloads(
    manager: State<'_, downloads::DownloadsManager>,
) -> CmdResult<Vec<downloads::AssetStatus>> {
    Ok(manager.snapshot())
}

/// Start (or resume) downloading the asset for `entry_id`. Idempotent.
#[tauri::command]
pub async fn start_local_llm_download(app: AppHandle, entry_id: String) -> CmdResult<()> {
    let manager = app.state::<downloads::DownloadsManager>();
    manager.start(app.clone(), &entry_id)?;
    Ok(())
}

/// Stop an in-flight download but keep the `.part` on disk so it can
/// be resumed later. No-op if the worker isn't running.
#[tauri::command]
pub async fn pause_local_llm_download(
    manager: State<'_, downloads::DownloadsManager>,
    entry_id: String,
) -> CmdResult<()> {
    manager.pause(&entry_id);
    Ok(())
}

/// Stop an in-flight download AND wipe the `.part` + final files from
/// disk. Used by both the panel's Cancel and Delete affordances.
#[tauri::command]
pub async fn cancel_local_llm_download(
    manager: State<'_, downloads::DownloadsManager>,
    entry_id: String,
) -> CmdResult<()> {
    manager.cancel_and_delete(&entry_id)?;
    Ok(())
}

/// Connection params for the running server (URL + bearer token + alias).
/// `None` while stopped / starting / crashed. Voice Pilot reads this to
/// POST chat completions directly into the user's configured brain.
#[tauri::command]
pub async fn get_local_llm_endpoint(
    manager: State<'_, local_llm::Manager>,
) -> CmdResult<Option<local_llm::Endpoint>> {
    Ok(manager.endpoint())
}

/// What `session_id`'s local turn is doing before its first output:
/// loading the model, restoring its saved chat, or reading the
/// conversation (tokens read so far, out of the size its last turn ended
/// at). `None` when it isn't waiting on the local model — cloud turns
/// always get `None`.
#[tauri::command]
pub async fn get_local_llm_reading_progress(
    app: AppHandle,
    session_id: String,
) -> CmdResult<Option<local_llm::ReadingProgress>> {
    run_blocking(move || {
        let progress = app
            .state::<local_llm::Manager>()
            .reading_progress(&session_id)
            .or_else(|| {
                crate::agents::local_turn::is_local_start_pending(&session_id)
                    .then(|| local_llm::ReadingProgress::stage(local_llm::ReadingStage::Loading))
            });
        Ok(progress.map(|mut progress| {
            if progress.stage == local_llm::ReadingStage::Reading {
                progress.total = last_context_tokens(&session_id);
            }
            progress
        }))
    })
    .await
}

/// Context size recorded when the session's last turn ended — the best
/// available estimate of the prompt now being read.
fn last_context_tokens(session_id: &str) -> Option<u32> {
    let raw = crate::models::sessions::get_session_context_usage(session_id)
        .ok()
        .flatten()?;
    used_tokens(&raw)
}

fn used_tokens(raw_meta: &str) -> Option<u32> {
    let meta: serde_json::Value = serde_json::from_str(raw_meta).ok()?;
    meta["usedTokens"]
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .filter(|n| *n > 0)
}

#[cfg(test)]
mod reading_progress_tests {
    use super::used_tokens;

    #[test]
    fn total_comes_from_the_last_recorded_context_size() {
        assert_eq!(
            used_tokens(r#"{"modelId":"m","usedTokens":70123,"maxTokens":131072,"percentage":53}"#),
            Some(70_123)
        );
        assert_eq!(used_tokens(r#"{"usedTokens":0}"#), None);
        assert_eq!(used_tokens("not json"), None);
    }
}
