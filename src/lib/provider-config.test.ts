import { describe, expect, it } from "vitest";
import {
	expandRetiredEnabledIds,
	RETIRED_MODEL_SUCCESSORS,
	resolveOfficialEnabled,
	retiredModelSuccessor,
	toggleEnabled,
} from "./provider-config";

const CODEX_AVAILABLE = [
	{ slug: "gpt-6.2-sol" },
	{ slug: "gpt-6.3-astra" },
	{ slug: "gpt-6.1-terra" },
	{ slug: "gpt-6-luna" },
	{ slug: "gpt-5.5" },
	{ slug: "gpt-5.4" },
	{ slug: "gpt-5.4-mini" },
	{ slug: "codex:custom|model" },
];

const CLAUDE_AVAILABLE = [
	{ slug: "claude-fable-5-2[1m]" },
	{ slug: "claude-opus-5-5[1m]" },
	{ slug: "claude-sonnet-5-5[1m]" },
	{ slug: "sonnet" },
	{ slug: "haiku" },
	{ slug: "claude-custom|gateway|model" },
];

describe("resolveOfficialEnabled", () => {
	it("defaults Codex to the current GPT-6.x lineup and custom models", () => {
		expect(resolveOfficialEnabled("codex", null, CODEX_AVAILABLE)).toEqual([
			"gpt-6.2-sol",
			"gpt-6.3-astra",
			"gpt-6.1-terra",
			"gpt-6-luna",
			"codex:custom|model",
		]);
	});

	it("preserves an explicit Codex model selection", () => {
		expect(
			resolveOfficialEnabled("codex", ["gpt-5.5"], CODEX_AVAILABLE),
		).toEqual(["gpt-5.5"]);
	});

	it("defaults Claude to current models and user-configured custom models", () => {
		expect(resolveOfficialEnabled("claude", null, CLAUDE_AVAILABLE)).toEqual([
			"claude-fable-5-2[1m]",
			"claude-opus-5-5[1m]",
			"claude-sonnet-5-5[1m]",
			"sonnet",
			"haiku",
			"claude-custom|gateway|model",
		]);
	});

	it("carries a pre-refresh explicit selection to the successors", () => {
		expect(
			resolveOfficialEnabled(
				"codex",
				["gpt-6-sol", "gpt-6-astra", "gpt-6-luna"],
				CODEX_AVAILABLE,
			),
		).toEqual(["gpt-6.2-sol", "gpt-6.3-astra", "gpt-6-luna"]);
		expect(
			resolveOfficialEnabled(
				"claude",
				["claude-fable-5[1m]", "haiku", "claude-opus-5-5[1m]"],
				CLAUDE_AVAILABLE,
			),
		).toEqual(["claude-fable-5-2[1m]", "haiku", "claude-opus-5-5[1m]"]);
	});

	it("lets the user turn a carried-over successor off", () => {
		const enabled = resolveOfficialEnabled(
			"codex",
			["gpt-6-sol", "gpt-6-luna"],
			CODEX_AVAILABLE,
		);
		// The settings toggle persists a clean list without the retired id,
		// so the successor does not reappear.
		const next = toggleEnabled(enabled, CODEX_AVAILABLE, "gpt-6.2-sol");
		expect(next).toEqual(["gpt-6-luna"]);
		expect(resolveOfficialEnabled("codex", next, CODEX_AVAILABLE)).toEqual([
			"gpt-6-luna",
		]);
	});
});

describe("retired model successors", () => {
	it("maps each retired id to a live, non-retired model", () => {
		const live = new Set(
			[...CODEX_AVAILABLE, ...CLAUDE_AVAILABLE].map((m) => m.slug),
		);
		for (const [retired, successor] of Object.entries(
			RETIRED_MODEL_SUCCESSORS,
		)) {
			expect(live.has(successor)).toBe(true);
			expect(live.has(retired)).toBe(false);
			expect(retiredModelSuccessor(successor)).toBeNull();
		}
	});

	it("dedupes when two retired ids share a successor", () => {
		expect(
			expandRetiredEnabledIds(["gpt-6-sol", "gpt-5.6-sol", "gpt-5.5"]),
		).toEqual(["gpt-6.2-sol", "gpt-5.5"]);
		expect(retiredModelSuccessor("constructor")).toBeNull();
	});
});
