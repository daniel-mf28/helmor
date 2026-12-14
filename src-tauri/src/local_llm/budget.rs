//! Memory budget for a local model: what has to fit in RAM before the
//! chat memory (KV cache) gets any. Pure arithmetic so the panel's
//! estimate and the launch-time default context share one formula.
//!
//! These are estimates from file sizes and the GGUF header, never
//! measurements: the real footprint also depends on llama.cpp's compute
//! buffers, its prompt cache and macOS paging.

use serde::Serialize;

const GIB: u64 = 1_073_741_824;

/// Smallest system + app reserve: macOS, Helmor and a browser need room.
const MIN_HEADROOM_BYTES: u64 = 4 * GIB;
/// Reserve as a share of RAM on larger machines.
const HEADROOM_FRACTION: f64 = 0.15;
/// llama.cpp compute/scratch buffers and runtime overhead, at least this…
const MIN_RUNTIME_OVERHEAD_BYTES: u64 = GIB / 2;
/// …or this share of the weights, whichever is larger.
const RUNTIME_OVERHEAD_FRACTION: f64 = 0.05;

/// llama.cpp's own default prompt-cache cap (`--cache-ram 8192` MiB).
const MAX_PROMPT_CACHE_BYTES: u64 = 8 * GIB;
const MIN_PROMPT_CACHE_BYTES: u64 = GIB;

/// The fixed parts of the estimate for one model on one machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryBudget {
    pub total_ram_bytes: u64,
    /// Kept free for macOS and other apps.
    pub headroom_bytes: u64,
    /// Weights on disk: every shard plus a vision projector if one loads.
    pub weight_bytes: u64,
    pub runtime_overhead_bytes: u64,
    /// Chat memory per token of context (fp16 KV cache, from the header).
    pub kv_bytes_per_token: u32,
}

impl MemoryBudget {
    pub fn new(total_ram_gb: u8, weight_bytes: u64, kv_bytes_per_token: u32) -> Self {
        let total_ram_bytes = u64::from(total_ram_gb) * GIB;
        let headroom_bytes =
            MIN_HEADROOM_BYTES.max(((total_ram_bytes as f64) * HEADROOM_FRACTION) as u64);
        let runtime_overhead_bytes = MIN_RUNTIME_OVERHEAD_BYTES
            .max(((weight_bytes as f64) * RUNTIME_OVERHEAD_FRACTION) as u64);
        Self {
            total_ram_bytes,
            headroom_bytes,
            weight_bytes,
            runtime_overhead_bytes,
            kv_bytes_per_token,
        }
    }

    /// Bytes left for chat memory after weights, overhead and the reserve.
    /// `None` when the machine size is unknown.
    pub fn kv_room_bytes(&self) -> Option<u64> {
        if self.total_ram_bytes == 0 {
            return None;
        }
        Some(
            self.total_ram_bytes
                .saturating_sub(self.headroom_bytes)
                .saturating_sub(self.weight_bytes)
                .saturating_sub(self.runtime_overhead_bytes),
        )
    }

    /// Estimated total for a given context window.
    pub fn estimated_bytes(&self, context_tokens: u32) -> u64 {
        self.weight_bytes
            + self.runtime_overhead_bytes
            + u64::from(context_tokens) * u64::from(self.kv_bytes_per_token)
    }

    /// Bound for llama.cpp's prompt cache (`--cache-ram`): saved states of
    /// other prompts, so that when a different request uses the single
    /// slot (Claude Code's side requests, a title, a second chat) the
    /// conversation doesn't have to be re-read from scratch — minutes for a
    /// long chat on a big model. One context's worth is what it takes to
    /// hold the main conversation, so that's the bound: at least 1 GiB,
    /// never past llama.cpp's own 8 GiB default. Never 0: measured on a
    /// 27 GB model, disabling it turned a 0.8 s continuation into 188 s.
    /// It's a cap (used as needed), counted in the estimate at its maximum,
    /// and it is NOT freed when the model sleeps (b13171 `destroy()`).
    pub fn prompt_cache_bytes(&self, context_tokens: u32) -> u64 {
        let kv = u64::from(context_tokens) * u64::from(self.kv_bytes_per_token);
        kv.clamp(MIN_PROMPT_CACHE_BYTES, MAX_PROMPT_CACHE_BYTES)
    }

    /// `--cache-ram` value in MiB for [`Self::prompt_cache_bytes`].
    pub fn prompt_cache_mib(&self, context_tokens: u32) -> u32 {
        u32::try_from(self.prompt_cache_bytes(context_tokens) / (1024 * 1024)).unwrap_or(u32::MAX)
    }

    /// Largest context that fits with the weights fully in memory too.
    pub fn max_fitting_tokens(&self) -> Option<u64> {
        let room = self.kv_room_bytes()?;
        Some(room / u64::from(self.kv_bytes_per_token.max(1)))
    }

    /// Memory that can't be given back while the model is loaded: runtime
    /// buffers, chat memory (KV) and the prompt cache. The weights are a
    /// read-only file mapping — macOS can drop and re-read those pages, so
    /// a model whose file is close to (or past) RAM still runs, slower
    /// when pages have to come back from disk. Measured: a 27 GB MoE GGUF
    /// at 124K context held 3.5 GB of footprint plus ~16 GB of mapped file.
    pub fn hard_bytes(&self, context_tokens: u32) -> u64 {
        self.runtime_overhead_bytes
            + u64::from(context_tokens) * u64::from(self.kv_bytes_per_token)
            + self.prompt_cache_bytes(context_tokens)
    }

    /// Does the non-reclaimable part for `context_tokens` fit with the
    /// system reserve intact? `false` when RAM is unknown.
    pub fn fits(&self, context_tokens: u32) -> bool {
        self.total_ram_bytes > 0
            && self.hard_bytes(context_tokens)
                <= self.total_ram_bytes.saturating_sub(self.headroom_bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weights_near_ram_leave_no_strict_room_but_still_run() {
        // 32 GB Mac, 26.8 GB of weights: no room with the weights fully
        // resident, but the non-reclaimable part (runtime + chat + cache)
        // fits easily — this is the setup that ran fine at 124K.
        let weights = (26.8 * GIB as f64) as u64;
        let budget = MemoryBudget::new(32, weights, 26_000);
        assert_eq!(budget.kv_room_bytes(), Some(0));
        assert!(budget.fits(126_976));
        assert!(budget.hard_bytes(126_976) < 9 * GIB);
    }

    #[test]
    fn hard_memory_alone_can_fail_to_fit() {
        // 8 GB Mac: 4 GB reserve; 64K × 64 KB = 4 GB of chat memory + cache.
        let budget = MemoryBudget::new(8, 2 * GIB, 65_536);
        assert!(!budget.fits(65_536));
        assert!(budget.fits(8_192));
    }

    #[test]
    fn small_model_has_room() {
        let budget = MemoryBudget::new(32, 4 * GIB, 65_536);
        // 32 − 4.8 − 4 − 0.5 ≈ 22.7 GB → ~372K tokens at 64 KB/token.
        let max = budget.max_fitting_tokens().unwrap();
        assert!((300_000..400_000).contains(&max), "{max}");
        assert!(budget.fits(262_144));
    }

    #[test]
    fn small_machines_keep_at_least_four_gb_free() {
        let budget = MemoryBudget::new(8, 0, 1);
        assert_eq!(budget.headroom_bytes, 4 * GIB);
    }

    #[test]
    fn unknown_ram_is_not_a_fit_claim() {
        let budget = MemoryBudget::new(0, GIB, 1);
        assert_eq!(budget.kv_room_bytes(), None);
        assert!(!budget.fits(4_096));
    }

    #[test]
    fn prompt_cache_is_one_context_between_one_and_eight_gib() {
        let budget = MemoryBudget::new(32, 4 * GIB, 65_536);
        assert_eq!(budget.prompt_cache_bytes(32_768), 2 * GIB);
        assert_eq!(budget.prompt_cache_bytes(4_096), GIB, "floor");
        assert_eq!(budget.prompt_cache_bytes(262_144), 8 * GIB, "cap");
        assert_eq!(budget.prompt_cache_mib(131_072), 8192);
    }

    #[test]
    fn prompt_cache_is_never_disabled() {
        // The regression: weights near RAM used to compute a cache of 0.
        let full = MemoryBudget::new(32, (26.8 * GIB as f64) as u64, 26_000);
        assert!(full.prompt_cache_mib(126_976) >= 1024);
        assert!(MemoryBudget::new(0, GIB, 0).prompt_cache_mib(4_096) >= 1024);
    }

    #[test]
    fn estimate_adds_up() {
        let budget = MemoryBudget::new(16, 2 * GIB, 1_000);
        assert_eq!(
            budget.estimated_bytes(10),
            2 * GIB + budget.runtime_overhead_bytes + 10_000
        );
    }
}
