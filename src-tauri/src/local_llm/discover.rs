//! Finds every GGUF the user already has on disk (Helmor's own models folder
//! and LM Studio's), so each one can appear in the model picker without being
//! added by hand.

use std::path::{Path, PathBuf};

/// Picker ids for a specific on-disk model: `helmor-local:<absolute path>`.
pub const PATH_ID_PREFIX: &str = "helmor-local:";
const MAX_DEPTH: usize = 4;

/// The on-disk path a picker id points at, if it names one.
pub fn path_from_model_id(model_id: &str) -> Option<&str> {
    model_id
        .strip_prefix(PATH_ID_PREFIX)
        .filter(|path| !path.trim().is_empty())
}

pub fn model_id_for_path(path: &Path) -> String {
    format!("{PATH_ID_PREFIX}{}", path.display())
}

/// Every chat-capable GGUF under the known model folders, sorted by path.
pub fn discover_models() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Ok(dir) = crate::data_dir::local_llm_models_dir() {
        roots.push(dir);
    }
    if let Some(home) = crate::platform::paths::home_dir() {
        roots.push(home.join(".lmstudio").join("models"));
    }
    let mut found = Vec::new();
    for root in roots {
        collect(&root, 0, &mut found);
    }
    found.sort();
    found.dedup();
    found
}

fn collect(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if depth < MAX_DEPTH {
                collect(&path, depth + 1, out);
            }
        } else if is_chat_model_file(&path) {
            out.push(path);
        }
    }
}

/// A `.gguf` that is a loadable model: not a vision projector, and for
/// multi-part models only the first shard (llama-server loads the rest).
fn is_chat_model_file(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let lower = name.to_lowercase();
    if !lower.ends_with(".gguf") || lower.contains("mmproj") {
        return false;
    }
    match lower.find("-of-") {
        Some(at) => lower[..at].ends_with("-00001"),
        None => true,
    }
}

/// Total bytes on disk for a model, counting every shard of a multi-part
/// GGUF (`Name-00001-of-00003.gguf` + its siblings). 0 when unreadable.
pub fn model_bytes(path: &Path) -> u64 {
    model_files(path)
        .iter()
        .map(|p| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0))
        .sum()
}

/// Every file of a model: the path itself, or all shards of a multi-part
/// GGUF (whether or not they exist on disk).
pub fn model_files(path: &Path) -> Vec<PathBuf> {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return Vec::new();
    };
    let Some((prefix, total)) = shard_parts(name) else {
        return vec![path.to_path_buf()];
    };
    let dir = path.parent().unwrap_or(Path::new(""));
    (1..=total)
        .map(|i| dir.join(format!("{prefix}-{i:05}-of-{total:05}.gguf")))
        .collect()
}

/// `("Name", 3)` for `Name-00001-of-00003.gguf`.
fn shard_parts(name: &str) -> Option<(&str, u32)> {
    let stem = name.strip_suffix(".gguf")?;
    let (head, total) = stem.rsplit_once("-of-")?;
    let total: u32 = total.parse().ok()?;
    let (prefix, index) = head.rsplit_once('-')?;
    (index.len() == 5 && index.parse::<u32>().is_ok()).then_some((prefix, total))
}

/// Picker label for a model file: `Qwen4-35B-A3B-UD-IQ3_XXS-00001-of-00002`
/// becomes `Qwen4 35B A3B`. Shard numbers and quantization tags (Q4_K_M,
/// IQ3_XXS, UD, F16, …) are dropped and dashes become spaces.
pub fn display_name(path: &Path) -> String {
    let stem = path
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| shard_parts(n).map_or(n.trim_end_matches(".gguf"), |(p, _)| p))
        .unwrap_or("");
    let words: Vec<&str> = stem
        .split(['-', '_', ' '])
        .filter(|w| !w.is_empty())
        .collect();
    // Cut at the first quantization tag; `_` splits Q4_K_M into pieces, so
    // everything after the tag goes too.
    let end = words
        .iter()
        .position(|w| is_quant_tag(w))
        .unwrap_or(words.len());
    let name = words[..end].join(" ");
    if name.is_empty() {
        stem.to_string()
    } else {
        name
    }
}

fn is_quant_tag(word: &str) -> bool {
    let w = word.to_ascii_uppercase();
    if matches!(
        w.as_str(),
        "UD" | "GGUF" | "F16" | "BF16" | "F32" | "FP16" | "FP8" | "MXFP4"
    ) {
        return true;
    }
    // Q4, Q8, IQ3, TQ1, …: a quant prefix followed by a bit width.
    let rest = w
        .strip_prefix("IQ")
        .or_else(|| w.strip_prefix("TQ"))
        .or_else(|| w.strip_prefix('Q'));
    rest.is_some_and(|r| !r.is_empty() && r.chars().next().is_some_and(|c| c.is_ascii_digit()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn display_names_drop_shards_and_quant_tags() {
        let name = |p: &str| display_name(Path::new(p));
        assert_eq!(
            name("/m/Qwen4-35B-A3B-UD-IQ3_XXS-00001-of-00002.gguf"),
            "Qwen4 35B A3B"
        );
        assert_eq!(
            name("/m/LFM2.5-24B-A2B-Uncensored-AD-Q4_K_M.gguf"),
            "LFM2.5 24B A2B Uncensored AD"
        );
        assert_eq!(name("/m/Nex-mini.gguf"), "Nex mini");
        assert_eq!(name("/m/gpt-oss-20b-MXFP4.gguf"), "gpt oss 20b");
        assert_eq!(name("/m/Q4_K_M.gguf"), "Q4_K_M");
    }

    #[test]
    fn model_bytes_counts_every_shard() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("Big-00001-of-00002.gguf");
        std::fs::write(&first, vec![0u8; 10]).unwrap();
        std::fs::write(dir.path().join("Big-00002-of-00002.gguf"), vec![0u8; 5]).unwrap();
        assert_eq!(model_bytes(&first), 15);
        let single = dir.path().join("One.gguf");
        std::fs::write(&single, vec![0u8; 7]).unwrap();
        assert_eq!(model_bytes(&single), 7);
        assert_eq!(model_bytes(&dir.path().join("missing.gguf")), 0);
    }

    #[test]
    fn filters_projectors_and_later_shards() {
        assert!(is_chat_model_file(Path::new("/m/Nex-Q3_K_M.gguf")));
        assert!(!is_chat_model_file(Path::new("/m/mmproj-Nex-f16.gguf")));
        assert!(is_chat_model_file(Path::new("/m/Big-00001-of-00003.gguf")));
        assert!(!is_chat_model_file(Path::new("/m/Big-00002-of-00003.gguf")));
        assert!(!is_chat_model_file(Path::new("/m/readme.txt")));
    }

    #[test]
    fn id_round_trips_path() {
        let id = model_id_for_path(Path::new("/m/a b.gguf"));
        assert_eq!(path_from_model_id(&id), Some("/m/a b.gguf"));
        assert_eq!(path_from_model_id("helmor-local"), None);
    }
}
