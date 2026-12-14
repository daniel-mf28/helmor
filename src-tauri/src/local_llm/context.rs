//! Context-window budgeting: pick the right `-c` for the active model.
//! Every input (trained max, KV bytes/token) comes from the GGUF
//! header and the weight files on disk — catalog estimates are
//! deliberately not used, so the panel display and the value
//! llama-server actually allocates can't drift.

use anyhow::{Context, Result};

use super::{budget::MemoryBudget, catalog, gguf, hardware, settings::mutate_settings};

/// Lower bound for the `-c` slider — going below 4K breaks routing on
/// non-trivial prompts.
pub const MIN_CONTEXT_TOKENS: u32 = 4_096;

const CONTEXT_PRESETS: &[u32] = &[4_096, 8_192, 16_384, 32_768, 65_536, 131_072, 262_144];

/// Pick the runtime `-c` value for `model_path`.
///
/// Both catalog and custom paths take the same route: read the GGUF
/// header, then apply override → hardware-aware default. The only
/// distinction is the settings-map key used for the override (catalog
/// `entry.id` vs `custom:<absolute-path>`). When the GGUF can't be read
/// (file not downloaded, corrupt header, unsupported version) we return
/// the safe fallback constant so the caller can keep degraded service.
pub(super) fn resolve_context_for_path(model_path: &str) -> u32 {
    if model_path.trim().is_empty() {
        return catalog::FALLBACK_CONTEXT_TOKENS;
    }
    let settings = super::settings::load_settings();
    let path = std::path::Path::new(model_path);
    let meta = match gguf::read_metadata(path) {
        Ok(meta) => meta,
        Err(error) => {
            tracing::debug!(
                model_path,
                error = %error,
                "GGUF metadata read failed; falling back to {}",
                catalog::FALLBACK_CONTEXT_TOKENS,
            );
            return catalog::FALLBACK_CONTEXT_TOKENS;
        }
    };
    let override_key = override_key_for_path(model_path);
    if let Some(&override_value) = settings.context_overrides.get(&override_key) {
        return override_value.clamp(MIN_CONTEXT_TOKENS, meta.context_length);
    }
    default_context_for_path(&meta, path)
}

/// `--cache-ram` (MiB) for `model_path` at `context_tokens`: the bounded
/// prompt cache the memory estimate counts. `0` (disabled) when the
/// header can't be read — never llama.cpp's unbudgeted 8 GiB default.
pub(super) fn prompt_cache_mib_for_path(model_path: &str, context_tokens: u32) -> u32 {
    let path = std::path::Path::new(model_path);
    match gguf::read_metadata(path) {
        Ok(meta) => budget_for(&meta, path).prompt_cache_mib(context_tokens),
        // Unknown shape: a modest cache, never none.
        Err(_) => 2048,
    }
}

/// Hardware-aware default for a model file on this machine.
pub fn default_context_for_path(meta: &gguf::ModelMetadata, path: &std::path::Path) -> u32 {
    compute_default_context(&budget_for(meta, path), meta.context_length)
}

/// The memory budget for `path` on this machine.
pub fn budget_for(meta: &gguf::ModelMetadata, path: &std::path::Path) -> MemoryBudget {
    MemoryBudget::new(
        hardware::detect().total_ram_gb,
        super::launch::weight_bytes(path),
        meta.kv_bytes_per_token(),
    )
}

/// Settings-map key for `context_overrides` entries on user-supplied
/// GGUFs. Prefixed so it can't collide with a catalog id.
pub fn custom_override_key(path: &str) -> String {
    format!("custom:{path}")
}

/// Choose the override key for a model path: catalog `entry.id` when
/// the path lives under our `local-llm/models/` cache, else `custom:<path>`.
fn override_key_for_path(model_path: &str) -> String {
    for entry in catalog::catalog() {
        if let Some(first) = entry.files.first() {
            let expected_suffix = format!("local-llm/models/{first}");
            if model_path.ends_with(&expected_suffix) {
                return entry.id;
            }
        }
    }
    custom_override_key(model_path)
}

/// Largest preset (powers of 2 from 4K to 256K) that stays under the
/// model's trained window AND fits beside the weights, runtime overhead
/// and the system reserve. When even 4K doesn't fit (or RAM is unknown)
/// this returns the 4K floor — callers must use [`MemoryBudget::fits`]
/// to tell the user it doesn't fit rather than implying it's safe.
pub fn compute_default_context(budget: &MemoryBudget, model_max_context_tokens: u32) -> u32 {
    let Some(max_tokens) = budget.max_fitting_tokens() else {
        return MIN_CONTEXT_TOKENS;
    };
    let mut best = MIN_CONTEXT_TOKENS;
    for &preset in CONTEXT_PRESETS {
        if preset > model_max_context_tokens || u64::from(preset) > max_tokens {
            break;
        }
        best = preset;
    }
    // Weights close to RAM leave no strict room, yet such models run (the
    // weights page from disk). Don't default them below what a coding
    // chat needs when the non-reclaimable part still fits.
    let coding_floor = super::MIN_AGENT_CONTEXT_TOKENS.min(model_max_context_tokens);
    if best < coding_floor && budget.fits(coding_floor) {
        best = coding_floor;
    }
    best
}

/// Write a per-entry context override (or remove it when `value`
/// matches the hardware-aware default — keeps settings tidy and lets
/// the default re-evaluate if the user upgrades their Mac).
///
/// Both catalog entries and custom paths route through the GGUF
/// metadata — the panel only renders the slider once inspect has
/// succeeded, so by the time this is called we're guaranteed to have a
/// real file to read. Returns the value actually saved (after clamping).
pub fn set_context_override(entry_id: &str, value: u32) -> Result<u32> {
    let path = if let Some(custom_path) = entry_id.strip_prefix("custom:") {
        std::path::PathBuf::from(custom_path)
    } else {
        let entry = catalog::catalog()
            .into_iter()
            .find(|e| e.id == entry_id)
            .with_context(|| format!("unknown catalog entry: {entry_id}"))?;
        let first_file = entry.files.first().context("catalog entry has no files")?;
        crate::data_dir::local_llm_models_dir()?.join(first_file)
    };
    let meta = gguf::read_metadata(&path)
        .with_context(|| format!("read GGUF metadata for override target: {}", path.display()))?;
    let clamped = value.clamp(MIN_CONTEXT_TOKENS, meta.context_length);
    let default = default_context_for_path(&meta, &path);

    mutate_settings(|settings| {
        if clamped == default {
            settings.context_overrides.remove(entry_id);
        } else {
            settings
                .context_overrides
                .insert(entry_id.to_string(), clamped);
        }
        Ok(())
    })
    .context("persist Local LLM context override")?;
    Ok(clamped)
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIB: u64 = 1_073_741_824;

    fn budget(ram_gb: u8, weights: u64, kv: u32) -> MemoryBudget {
        MemoryBudget::new(ram_gb, weights, kv)
    }

    #[test]
    fn picks_largest_preset_within_model_max_and_ram() {
        // 16 GB, 2 GB weights, 64 KB/token: room ≈ 16−4−2−0.5 = 9.5 GB
        // ≈ 155K tokens → 128K preset, also the trained max.
        assert_eq!(
            compute_default_context(&budget(16, 2 * GIB, 65_536), 131_072),
            131_072
        );
    }

    #[test]
    fn weights_shrink_the_default() {
        // Same model shape, but 20 GB of weights on a 32 GB Mac:
        // room ≈ 32−4.8−20−1 = 6.2 GB ≈ 101K tokens → 64K.
        assert_eq!(
            compute_default_context(&budget(32, 20 * GIB, 65_536), 262_144),
            65_536
        );
        // Ignoring the weights would have picked 256K.
        assert_eq!(
            compute_default_context(&budget(32, 0, 65_536), 262_144),
            262_144
        );
    }

    #[test]
    fn weights_near_ram_default_to_the_coding_floor_not_4k() {
        // 26.8 GB of weights on 32 GB: no strict room, but the model runs
        // (weights page from disk), so default to what coding needs.
        let b = budget(32, (26.8 * GIB as f64) as u64, 26_000);
        assert_eq!(compute_default_context(&b, 262_144), 32_768);
        assert!(b.fits(32_768));
    }

    #[test]
    fn stays_at_the_floor_when_even_coding_context_cannot_fit() {
        // 8 GB Mac, 256 KB/token: 32K would need 8 GB of chat memory.
        let b = budget(8, 6 * GIB, 262_144);
        assert_eq!(compute_default_context(&b, 262_144), MIN_CONTEXT_TOKENS);
        assert!(!b.fits(32_768));
    }

    #[test]
    fn returns_min_on_unknown_hardware() {
        let b = budget(0, GIB, 65_536);
        assert_eq!(compute_default_context(&b, 131_072), MIN_CONTEXT_TOKENS);
        assert!(!b.fits(MIN_CONTEXT_TOKENS));
    }

    #[test]
    fn huge_macs_reach_model_max() {
        assert_eq!(
            compute_default_context(&budget(255, 30 * GIB, 65_536), 262_144),
            262_144
        );
    }
}
