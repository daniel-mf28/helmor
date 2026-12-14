import { describe, expect, test } from "bun:test";
import {
	listProviderModels,
	modelSupportsFastMode,
	pickFastestCodexModel,
} from "./model-catalog.js";

const six = ["low", "medium", "high", "xhigh", "max", "ultra"];
const five = ["low", "medium", "high", "xhigh", "max"];

describe("Codex model catalog", () => {
	test("lists the current GPT-6.x lineup in upstream priority order", () => {
		const models = listProviderModels("codex");

		expect(models.slice(0, 4).map((model) => model.id)).toEqual([
			"gpt-6.2-sol",
			"gpt-6.3-astra",
			"gpt-6.1-terra",
			"gpt-6-luna",
		]);
		// Luna has no `ultra` tier; `persistent` is never exposed.
		expect(models.slice(0, 4).map((model) => model.effortLevels)).toEqual([
			six,
			six,
			six,
			five,
		]);
		expect(models.every((model) => model.supportsFastMode === true)).toBe(true);
	});

	test("no longer advertises models replaced by a newer same-family one", () => {
		const ids = listProviderModels("codex").map((model) => model.id);
		for (const retired of [
			"gpt-6-sol",
			"gpt-6-astra",
			"gpt-5.6-sol",
			"gpt-5.6-terra",
			"gpt-5.6-luna",
		]) {
			expect(ids).not.toContain(retired);
		}
	});

	test("keeps fast mode for sessions still pinned to a retired model", () => {
		expect(modelSupportsFastMode("codex", "gpt-6-sol")).toBe(true);
		expect(modelSupportsFastMode("codex", "gpt-5.6-luna")).toBe(true);
		expect(modelSupportsFastMode("codex", "gpt-unknown")).toBe(false);
	});

	test("uses GPT-6 Luna for lightweight background work", () => {
		expect(pickFastestCodexModel()).toBe("gpt-6-luna");
	});
});

describe("Claude model catalog", () => {
	test("lists the current Claude lineup with CLI-reported capabilities", () => {
		const models = listProviderModels("claude");
		expect(models.map((model) => model.id)).toEqual([
			"claude-fable-5-2[1m]",
			"claude-opus-5-5[1m]",
			"claude-sonnet-5-5[1m]",
			"sonnet",
			"haiku",
		]);
		// Haiku now resolves to Haiku 5.5, which supports effort.
		expect(models.map((model) => model.effortLevels)).toEqual([
			five,
			five,
			five,
			five,
			five,
		]);
		expect(
			models.filter((model) => model.supportsFastMode).map((m) => m.id),
		).toEqual(["claude-fable-5-2[1m]", "claude-opus-5-5[1m]"]);
	});

	test("fast mode follows the CLI for retired Opus pins", () => {
		expect(modelSupportsFastMode("claude", "claude-opus-5[1m]")).toBe(true);
		expect(modelSupportsFastMode("claude", "claude-opus-4-8[1m]")).toBe(true);
		// The CLI reports no fast mode for these.
		expect(modelSupportsFastMode("claude", "claude-opus-4-7[1m]")).toBe(false);
		expect(modelSupportsFastMode("claude", "claude-opus-4-6[1m]")).toBe(false);
		expect(modelSupportsFastMode("claude", "claude-fable-5[1m]")).toBe(false);
	});
});
