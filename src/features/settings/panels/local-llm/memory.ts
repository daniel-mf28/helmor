import type { LocalLlmMemoryBudget } from "@/lib/api";

export type MemoryFit = "ok" | "tight" | "over" | "unknown";

export type MemoryEstimate = {
	weightBytes: number;
	chatBytes: number;
	/** Bound for llama.cpp's prompt cache (`--cache-ram`). Counted at its
	 *  maximum; it can stay allocated while the model sleeps. */
	promptCacheBytes: number;
	runtimeBytes: number;
	totalBytes: number;
	totalRamBytes: number | null;
	fit: MemoryFit;
};

const GIB = 1_073_741_824;

/** `MemoryBudget::prompt_cache_bytes` in Rust: one context's worth of chat
 *  memory, at least 1 GiB, at most 8 GiB. Never 0 — without it any other
 *  request on the model forces the whole chat to be re-read. */
export function promptCacheBytes(
	budget: LocalLlmMemoryBudget,
	contextTokens: number,
): number {
	const kv = contextTokens * budget.kvBytesPerToken;
	return Math.min(Math.max(kv, GIB), 8 * GIB);
}

/** Same arithmetic as `MemoryBudget` in Rust: weights + runtime overhead
 *  + chat memory (KV cache) for `contextTokens` + the bounded prompt
 *  cache. An estimate from file sizes — never a measurement. */
export function estimateMemory(
	budget: LocalLlmMemoryBudget,
	contextTokens: number,
): MemoryEstimate {
	const chatBytes = contextTokens * budget.kvBytesPerToken;
	const cacheBytes = promptCacheBytes(budget, contextTokens);
	const totalBytes =
		budget.weightBytes + budget.runtimeOverheadBytes + chatBytes + cacheBytes;
	const totalRamBytes = budget.totalRamBytes > 0 ? budget.totalRamBytes : null;
	let fit: MemoryFit = "unknown";
	// The weights are a file mapping macOS can drop and re-read, so only the
	// rest (runtime + chat + cache) has to fit. Weights that don't fit on top
	// mean "tight": it runs, slower when pages come back from disk.
	const hardBytes = totalBytes - budget.weightBytes;
	if (totalRamBytes !== null) {
		const usable = totalRamBytes - budget.headroomBytes;
		if (hardBytes > usable) fit = "over";
		else if (totalBytes > usable) fit = "tight";
		else fit = "ok";
	}
	return {
		weightBytes: budget.weightBytes,
		chatBytes,
		promptCacheBytes: cacheBytes,
		runtimeBytes: budget.runtimeOverheadBytes,
		totalBytes,
		totalRamBytes,
		fit,
	};
}
