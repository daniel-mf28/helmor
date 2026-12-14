import { describe, expect, it } from "vitest";
import { estimateMemory, promptCacheBytes } from "./memory";

const GB = 1_073_741_824;
const budget = {
	totalRamBytes: 32 * GB,
	headroomBytes: 4.8 * GB,
	weightBytes: 20 * GB,
	runtimeOverheadBytes: 1 * GB,
	kvBytesPerToken: 65_536,
};

describe("estimateMemory", () => {
	it("adds weights, runtime, chat memory and the prompt cache", () => {
		const estimate = estimateMemory(budget, 16_384);
		expect(estimate.chatBytes).toBe(1 * GB);
		expect(estimate.promptCacheBytes).toBe(1 * GB);
		expect(estimate.totalBytes).toBe(23 * GB);
		expect(estimate.fit).toBe("ok");
	});

	it("weights that don't fit on top are tight, not a failure", () => {
		// The real case: 26.8 GB file on 32 GB at 124K ran fine.
		const big = {
			...budget,
			weightBytes: 26.8 * GB,
			runtimeOverheadBytes: 1.34 * GB,
			kvBytesPerToken: 26_000,
		};
		expect(estimateMemory(big, 126_976).fit).toBe("tight");
	});

	it("is over only when chat memory itself can't fit", () => {
		// 256K × 64 KB = 16 GB chat + 8 GB cache + 1 GB > 27.2 GB usable? no: 25 → tight
		expect(estimateMemory(budget, 262_144).fit).toBe("tight");
		const small = { ...budget, totalRamBytes: 16 * GB, headroomBytes: 4 * GB };
		expect(estimateMemory(small, 262_144).fit).toBe("over");
	});

	it("never claims a fit when RAM is unknown", () => {
		expect(estimateMemory({ ...budget, totalRamBytes: 0 }, 4096).fit).toBe(
			"unknown",
		);
	});
});

describe("promptCacheBytes", () => {
	it("is one context's worth, between 1 and 8 GiB, never zero", () => {
		expect(promptCacheBytes(budget, 32_768)).toBe(2 * GB);
		expect(promptCacheBytes(budget, 4_096)).toBe(1 * GB);
		expect(promptCacheBytes(budget, 262_144)).toBe(8 * GB);
		expect(
			promptCacheBytes({ ...budget, weightBytes: 31 * GB }, 126_976),
		).toBeGreaterThanOrEqual(1 * GB);
	});
});
