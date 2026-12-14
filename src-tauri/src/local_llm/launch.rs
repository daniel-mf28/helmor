//! Everything that decides HOW `llama-server` is launched: which files it
//! loads, the context window, thinking mode, idle sleep. [`LaunchConfig`]
//! is recorded on the running instance so the manager can tell whether
//! saved settings have drifted from what is actually live.

use std::path::{Path, PathBuf};

use anyhow::Result;

use super::{
    context::{prompt_cache_mib_for_path, resolve_context_for_path},
    settings::{normalize_model, Settings},
    thinking::ThinkingKwargs,
    API_MODEL, GPU_LAYERS, REASONING_MODE,
};

/// The launch-time knobs of one server process.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchConfig {
    pub model: String,
    pub context_tokens: u32,
    pub thinking: bool,
    /// 0 = never sleep.
    pub idle_sleep_minutes: u32,
    /// Prompt-cache bound (`--cache-ram`, MiB), part of the memory budget.
    pub cache_ram_mib: u32,
    /// Save / restore a chat's slot state on disk (`--slot-save-path`).
    pub chat_state_on_disk: bool,
}

impl LaunchConfig {
    /// What the saved settings ask for right now.
    pub fn desired(settings: &Settings) -> Self {
        let model = normalize_model(&settings.model);
        let context_tokens = resolve_context_for_path(&model);
        Self {
            cache_ram_mib: prompt_cache_mib_for_path(&model, context_tokens),
            context_tokens,
            model,
            thinking: settings.thinking,
            idle_sleep_minutes: settings.idle_sleep_minutes,
            chat_state_on_disk: settings.chat_state_on_disk,
        }
    }
}

/// Build the full `llama-server` argument list (minus host/port/key).
/// `slot_dir` is where chat state is saved; only used when the config
/// turns chat state on.
pub(super) fn server_args(
    config: &LaunchConfig,
    kwargs: &ThinkingKwargs,
    slot_dir: &Path,
) -> Result<Vec<String>> {
    let mut args = llm_server_args(llama_model_args(&config.model)?, config, kwargs);
    args.extend(slot_save_args(config, slot_dir));
    Ok(args)
}

/// `--slot-save-path DIR` only when chat state on disk is on: without it
/// llama.cpp refuses every save / restore request.
pub(super) fn slot_save_args(config: &LaunchConfig, slot_dir: &Path) -> Vec<String> {
    if !config.chat_state_on_disk {
        return Vec::new();
    }
    vec![
        "--slot-save-path".to_string(),
        slot_dir.to_string_lossy().into_owned(),
    ]
}

/// Every file the launch loads: weight shards, then the projector.
pub(super) fn loaded_files(model: &str) -> Vec<PathBuf> {
    let path = Path::new(model.trim());
    let mut files = super::discover::model_files(path);
    files.extend(resolve_mmproj_for_model(path));
    files
}

/// Append the fixed LLM-brain flags to the model args.
pub(super) fn llm_server_args(
    mut args: Vec<String>,
    config: &LaunchConfig,
    kwargs: &ThinkingKwargs,
) -> Vec<String> {
    args.extend([
        "--alias".to_string(),
        API_MODEL.to_string(),
        "-c".to_string(),
        config.context_tokens.to_string(),
        "-ngl".to_string(),
        GPU_LAYERS.to_string(),
    ]);
    args.extend(reasoning_args(config.thinking, kwargs));
    args.extend([
        // One slot keeps the whole window for one request; the server's
        // automatic slot count would split `-c` between requests.
        "--parallel".to_string(),
        "1".to_string(),
        // Chat-template rendering is required for tool calling.
        "--jinja".to_string(),
        // Errors only: keeps request logging quiet but lets a load failure
        // (e.g. an unknown model architecture) reach the startup error.
        "--log-verbosity".to_string(),
        "1".to_string(),
        // Bounded prompt cache, counted in the memory estimate. Without
        // it llama.cpp keeps up to 8 GiB of saved chat state in RAM —
        // and keeps it while the model sleeps.
        "--cache-ram".to_string(),
        config.cache_ram_mib.to_string(),
    ]);
    if config.idle_sleep_minutes > 0 {
        // llama.cpp's own idle sleep: frees weights + KV cache, keeps the
        // process and port, reloads on the next real request. Health,
        // props and model-list polls don't count as activity.
        args.extend([
            "--sleep-idle-seconds".to_string(),
            (u64::from(config.idle_sleep_minutes) * 60).to_string(),
        ]);
    }
    args
}

/// Reasoning flags. `--reasoning off` alone doesn't stop templates that
/// force-open a `<think>` block on every reply (e.g. Nex N2.5): the model
/// writes its plan into the visible answer followed by `</think>`. The
/// template kwargs are the models' own thinking switches (see
/// [`ThinkingKwargs`]). With thinking on, `deepseek` extraction returns the
/// reasoning as separate thinking blocks, never in the answer.
fn reasoning_args(thinking: bool, kwargs: &ThinkingKwargs) -> [String; 6] {
    let mode = if thinking { "on" } else { REASONING_MODE };
    [
        "--reasoning".to_string(),
        mode.to_string(),
        "--reasoning-format".to_string(),
        "deepseek".to_string(),
        "--chat-template-kwargs".to_string(),
        kwargs.get(thinking).to_string(),
    ]
}

/// Resolve `--model` (and `--mmproj` when a projector sits beside the weights).
fn llama_model_args(model: &str) -> Result<Vec<String>> {
    let trimmed = model.trim();
    if trimmed.is_empty() {
        anyhow::bail!("No model selected. Pick a curated model or set a custom path.");
    }
    let pb = PathBuf::from(trimmed);
    if !pb.is_file() {
        anyhow::bail!(
            "Model file not found: {trimmed}. Pick a curated model in Settings or point Custom model path at a real `.gguf` file."
        );
    }
    let mut args = vec!["--model".to_string(), trimmed.to_string()];
    if let Some(mmproj) = resolve_mmproj_for_model(&pb) {
        tracing::info!(model = trimmed, mmproj = %mmproj.display(), "vision mmproj detected");
        args.push("--mmproj".to_string());
        args.push(mmproj.to_string_lossy().into_owned());
    }
    Ok(args)
}

/// Bytes the launch actually loads: every weight shard plus the vision
/// projector when one will be passed via `--mmproj`.
pub fn weight_bytes(model_path: &Path) -> u64 {
    let projector = resolve_mmproj_for_model(model_path)
        .and_then(|p| std::fs::metadata(p).ok())
        .map_or(0, |m| m.len());
    super::discover::model_bytes(model_path) + projector
}

/// Match mmproj for `model_path`. Catalog: exact per-repo name (wrong-size
/// projectors crash llama-server). Custom: any sibling `mmproj-*.gguf`.
fn resolve_mmproj_for_model(model_path: &Path) -> Option<PathBuf> {
    let parent = model_path.parent()?;
    let file_name = model_path.file_name().and_then(|n| n.to_str())?;
    for entry in super::catalog::catalog() {
        if entry.files.iter().any(|f| f == file_name) {
            let mmproj_remote = entry.mmproj_file.as_deref()?;
            let local_name = super::asset_provider::mmproj_local_name(mmproj_remote, &entry.repo);
            let path = parent.join(local_name);
            return path.is_file().then_some(path);
        }
    }
    find_sibling_mmproj(parent)
}

/// Scan a directory for any `mmproj-*.gguf`. Preference order:
/// F16 > BF16 > F32 > anything else.
fn find_sibling_mmproj(parent: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(parent).ok()?;
    let mut candidates: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name().and_then(|n| n.to_str()).is_some_and(|name| {
                name.starts_with("mmproj-") && name.to_lowercase().ends_with(".gguf")
            })
        })
        .collect();
    candidates.sort_by_key(|p| {
        let name = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_lowercase();
        if name.contains("f16") && !name.contains("bf16") {
            0
        } else if name.contains("bf16") {
            1
        } else if name.contains("f32") {
            2
        } else {
            3
        }
    });
    candidates.into_iter().next()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(thinking: bool, idle: u32) -> LaunchConfig {
        LaunchConfig {
            model: "/m/a.gguf".into(),
            context_tokens: 65_536,
            thinking,
            idle_sleep_minutes: idle,
            cache_ram_mib: 2048,
            chat_state_on_disk: false,
        }
    }

    fn args(thinking: bool, idle: u32) -> Vec<String> {
        llm_server_args(
            vec!["--model".into(), "/m/a.gguf".into()],
            &config(thinking, idle),
            &ThinkingKwargs::default(),
        )
    }

    #[test]
    fn server_args_enable_tool_calling_and_single_slot() {
        let args = args(false, 0);
        let pos = |flag: &str| args.iter().position(|a| a == flag).unwrap();
        assert_eq!(args[0], "--model");
        assert!(args.iter().any(|a| a == "--jinja"));
        assert_eq!(args[pos("--alias") + 1], "helmor-local");
        assert_eq!(args[pos("-c") + 1], "65536");
        assert_eq!(args[pos("--reasoning") + 1], "off");
        assert_eq!(args[pos("--parallel") + 1], "1");
        assert_eq!(args[pos("--cache-ram") + 1], "2048");
        let kwargs: serde_json::Value =
            serde_json::from_str(&args[pos("--chat-template-kwargs") + 1]).unwrap();
        assert_eq!(kwargs["reasoning_effort"], "none");
        assert_eq!(kwargs["enable_thinking"], false);
    }

    #[test]
    fn thinking_on_extracts_reasoning_separately() {
        let args = args(true, 0);
        let pos = |flag: &str| args.iter().position(|a| a == flag).unwrap();
        assert_eq!(args[pos("--reasoning") + 1], "on");
        assert_eq!(args[pos("--reasoning-format") + 1], "deepseek");
        let kwargs: serde_json::Value =
            serde_json::from_str(&args[pos("--chat-template-kwargs") + 1]).unwrap();
        assert_eq!(kwargs["reasoning_effort"], "high");
        assert_eq!(kwargs["enable_thinking"], true);
    }

    #[test]
    fn idle_sleep_flag_only_when_enabled() {
        assert!(!args(false, 0).iter().any(|a| a == "--sleep-idle-seconds"));
        let args = args(false, 5);
        let pos = args
            .iter()
            .position(|a| a == "--sleep-idle-seconds")
            .unwrap();
        assert_eq!(args[pos + 1], "300");
    }

    #[test]
    fn slot_save_path_only_when_chat_state_is_on() {
        let dir = Path::new("/data/local-llm/chat-state");
        assert!(slot_save_args(&config(false, 5), dir).is_empty());
        let on = LaunchConfig {
            chat_state_on_disk: true,
            ..config(false, 5)
        };
        assert_eq!(
            slot_save_args(&on, dir),
            ["--slot-save-path", "/data/local-llm/chat-state"]
        );
    }

    #[test]
    fn weight_bytes_counts_sibling_projector() {
        let dir = tempfile::tempdir().unwrap();
        let model = dir.path().join("my-model.gguf");
        std::fs::write(&model, vec![0u8; 100]).unwrap();
        assert_eq!(weight_bytes(&model), 100);
        std::fs::write(dir.path().join("mmproj-F16.gguf"), vec![0u8; 30]).unwrap();
        assert_eq!(weight_bytes(&model), 130);
    }

    #[test]
    fn weight_bytes_sums_shards() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("M-00001-of-00002.gguf");
        std::fs::write(&first, vec![0u8; 10]).unwrap();
        std::fs::write(dir.path().join("M-00002-of-00002.gguf"), vec![0u8; 7]).unwrap();
        assert_eq!(weight_bytes(&first), 17);
    }
}
