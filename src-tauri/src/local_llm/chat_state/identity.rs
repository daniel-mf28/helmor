//! What a saved slot file is only valid for. llama.cpp's file header holds
//! a magic/version and layer shapes, not the model: a different GGUF of
//! the same shape would load the wrong state silently. So every file is
//! keyed by the exact files loaded, the launch knobs that change what the
//! cache holds, and the runtime build; any difference means "don't use".

use std::path::Path;

use serde::{Deserialize, Serialize};

/// Bump when Helmor changes how it writes / reads chat state.
const FORMAT: u32 = 1;

/// Path + size + modification time of one file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileStamp {
    pub path: String,
    pub bytes: u64,
    pub modified_ns: u128,
}

impl FileStamp {
    /// `None` path stamps (unreadable file) still record the path, so a
    /// later readable file never matches an unreadable one.
    pub fn of(path: &Path) -> Self {
        let meta = std::fs::metadata(path).ok();
        Self {
            path: path.display().to_string(),
            bytes: meta.as_ref().map_or(0, |m| m.len()),
            modified_ns: meta
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_nanos()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub format: u32,
    /// Weight shards then the vision projector, in load order.
    pub files: Vec<FileStamp>,
    pub context_tokens: u32,
    pub thinking: bool,
    /// The chat-template kwargs the server renders prompts with.
    pub template_kwargs: String,
    pub gpu_layers: String,
    /// The `llama-server` binary (stands in for the llama.cpp build tag).
    pub runtime: Option<FileStamp>,
}

/// Inputs gathered by the host (file stats, template kwargs).
pub struct IdentityInputs<'a> {
    pub files: &'a [std::path::PathBuf],
    pub context_tokens: u32,
    pub thinking: bool,
    pub template_kwargs: String,
    pub gpu_layers: &'a str,
    pub runtime: Option<&'a Path>,
}

impl Identity {
    pub fn new(inputs: IdentityInputs<'_>) -> Self {
        Self {
            format: FORMAT,
            files: inputs.files.iter().map(|p| FileStamp::of(p)).collect(),
            context_tokens: inputs.context_tokens,
            thinking: inputs.thinking,
            template_kwargs: inputs.template_kwargs,
            gpu_layers: inputs.gpu_layers.to_string(),
            runtime: inputs.runtime.map(FileStamp::of),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identity(dir: &Path, ctx: u32, thinking: bool) -> Identity {
        let files = [dir.join("m.gguf")];
        Identity::new(IdentityInputs {
            files: &files,
            context_tokens: ctx,
            thinking,
            template_kwargs: format!("{{\"enable_thinking\":{thinking}}}"),
            gpu_layers: "99",
            runtime: Some(&dir.join("llama-server")),
        })
    }

    #[test]
    fn same_files_and_knobs_match() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("m.gguf"), b"weights").unwrap();
        std::fs::write(dir.path().join("llama-server"), b"bin").unwrap();
        assert_eq!(
            identity(dir.path(), 65_536, false),
            identity(dir.path(), 65_536, false)
        );
    }

    #[test]
    fn any_launch_or_file_change_is_a_mismatch() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("m.gguf"), b"weights").unwrap();
        std::fs::write(dir.path().join("llama-server"), b"bin").unwrap();
        let base = identity(dir.path(), 65_536, false);
        assert_ne!(base, identity(dir.path(), 32_768, false), "context");
        assert_ne!(base, identity(dir.path(), 65_536, true), "thinking");
        // Same path, different contents (a re-downloaded / replaced GGUF).
        std::fs::write(dir.path().join("m.gguf"), b"other weights!").unwrap();
        assert_ne!(base, identity(dir.path(), 65_536, false), "model file");
        let base = identity(dir.path(), 65_536, false);
        std::fs::write(dir.path().join("llama-server"), b"new build").unwrap();
        assert_ne!(base, identity(dir.path(), 65_536, false), "runtime");
    }

    #[test]
    fn round_trips_through_json() {
        let dir = tempfile::tempdir().unwrap();
        let id = identity(dir.path(), 4096, true);
        let back: Identity = serde_json::from_str(&serde_json::to_string(&id).unwrap()).unwrap();
        assert_eq!(id, back);
    }
}
