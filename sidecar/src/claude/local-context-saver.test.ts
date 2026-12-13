import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildLocalContextHooks } from "./local-context-hooks.js";
import { recordMeter } from "./local-context-meter.js";
import {
	countChars,
	shouldShrinkTool,
	shrinkToolOutput,
} from "./local-context-saver.js";

const noSpill = () => {
	throw new Error("should not spill");
};

describe("shrinkToolOutput", () => {
	test("leaves output that fits untouched", () => {
		const output = { stdout: "ok", stderr: "", interrupted: false };
		const r = shrinkToolOutput(output, 1000, noSpill);
		expect(r.output).toBe(output);
		expect(r.spillPath).toBeNull();
	});

	test("cuts long strings, keeps shape, head and tail, spills full text", () => {
		const stdout = `HEAD${"x".repeat(50_000)}TAIL`;
		let spilled = "";
		const r = shrinkToolOutput(
			{ stdout, stderr: "warn", interrupted: false },
			4_000,
			(full) => {
				spilled = full;
				return "/tmp/full.txt";
			},
		);
		const out = r.output as {
			stdout: string;
			stderr: string;
			interrupted: boolean;
		};
		expect(Object.keys(out)).toEqual(["stdout", "stderr", "interrupted"]);
		expect(out.interrupted).toBe(false);
		expect(out.stderr).toBe("warn");
		expect(out.stdout.startsWith("HEAD")).toBe(true);
		expect(out.stdout.endsWith("TAIL")).toBe(true);
		expect(out.stdout).toContain("/tmp/full.txt");
		expect(r.keptChars).toBeLessThan(5_000);
		expect(r.originalChars).toBe(countChars({ stdout, stderr: "warn" }));
		expect(spilled).toContain(stdout);
		expect(spilled).toContain("warn");
	});

	test("single-string output spills as plain text", () => {
		const big = "line\n".repeat(5_000);
		let spilled = "";
		shrinkToolOutput(big, 2_000, (full) => {
			spilled = full;
			return "/tmp/x";
		});
		expect(spilled).toBe(big);
	});

	test("file tools are never trimmed", () => {
		expect(shouldShrinkTool("Read")).toBe(false);
		expect(shouldShrinkTool("Edit")).toBe(false);
		expect(shouldShrinkTool("Write")).toBe(false);
		expect(shouldShrinkTool("Bash")).toBe(true);
		expect(shouldShrinkTool("mcp__x__y")).toBe(true);
	});
});

describe("buildLocalContextHooks", () => {
	const signal = new AbortController().signal;
	const postInput = (tool: string, response: unknown) =>
		({
			hook_event_name: "PostToolUse",
			session_id: "s",
			transcript_path: "",
			cwd: "/",
			tool_name: tool,
			tool_input: {},
			tool_response: response,
			tool_use_id: "toolu_1",
		}) as never;

	test("no hooks for a turn with neither saver nor meter", () => {
		expect(
			buildLocalContextHooks({
				sessionId: "s",
				requestId: "r",
				saver: undefined,
				meter: false,
			}),
		).toBeUndefined();
	});

	test("replaces oversized Bash output and writes the spill file", async () => {
		const hooks = buildLocalContextHooks({
			sessionId: `test-${Date.now()}`,
			requestId: "r",
			saver: { maxChars: 4_000 },
			meter: false,
		});
		const hook = hooks?.PostToolUse?.[0]?.hooks[0];
		const stdout = "y".repeat(40_000);
		const res = (await hook?.(
			postInput("Bash", { stdout, stderr: "", interrupted: false }),
			"toolu_1",
			{ signal },
		)) as { hookSpecificOutput?: { updatedToolOutput?: { stdout: string } } };
		const cut = res.hookSpecificOutput?.updatedToolOutput?.stdout ?? "";
		expect(cut.length).toBeLessThan(5_000);
		const path = /saved to (\S+\.txt)/.exec(cut)?.[1] ?? "";
		expect(readFileSync(path, "utf8")).toBe(stdout);
	});

	test("leaves Read output alone and small output unchanged", async () => {
		const hooks = buildLocalContextHooks({
			sessionId: "s",
			requestId: "r",
			saver: { maxChars: 4_000 },
			meter: false,
		});
		const hook = hooks?.PostToolUse?.[0]?.hooks[0];
		const read = await hook?.(
			postInput("Read", { file: { content: "z".repeat(40_000) } }),
			"toolu_1",
			{ signal },
		);
		expect(read).toEqual({});
		const small = await hook?.(postInput("Bash", { stdout: "hi" }), "t", {
			signal,
		});
		expect(small).toEqual({});
	});

	test("meter-only turn records sizes without trimming", () => {
		const hooks = buildLocalContextHooks({
			sessionId: "s",
			requestId: "r",
			saver: undefined,
			meter: true,
		});
		expect(hooks?.PostToolUse).toHaveLength(1);
		expect(hooks?.PostToolUseFailure).toHaveLength(1);
	});
});

test("recordMeter appends JSON lines", () => {
	const path = join(mkdtempSync(join(tmpdir(), "meter-")), "m.jsonl");
	recordMeter("s1", "r1", { ev: "compact" }, path);
	recordMeter("s1", "r1", { ev: "result", turns: 3, isError: false }, path);
	const lines = readFileSync(path, "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l));
	expect(lines.map((l) => l.ev)).toEqual(["compact", "result"]);
	expect(lines[0].sid).toBe("s1");
});
