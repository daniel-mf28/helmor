/**
 * Regression: the continuation-grace fallback killed agents mid-tool.
 *
 * Sequence: agent backgrounds a task and ends its turn (`completed` is
 * deferred) -> the task settles -> the CLI re-invokes the agent on the same
 * query (the continuation) -> the agent runs a LONG foreground tool. Only
 * `system` events arrive during the tool; the old code re-armed the grace
 * timer on each of them (the old deferred `completed` was still set), so the
 * timer fired, replayed the stale result and `q.close()`d the CLI, which
 * SIGKILLed the running tool (exit 137).
 *
 * Fix under test: once the continuation has visibly started (or a tool call is
 * in flight) the grace fallback never fires. With no continuation at all, it
 * still does.
 */

import { afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { SendMessageParams } from "../session-manager.js";

type Step = SDKMessage | { delayMs: number };
let scenario: Step[] = [];
let queryCloseCount = 0;
const GRACE = "HELMOR_CLAUDE_BG_CONTINUATION_GRACE_MS";
// Exercise the former cutoff with a short deadline if it ever returns.
const DRAIN = "HELMOR_CLAUDE_BG_DRAIN_TIMEOUT_MS";
const prev = { grace: process.env[GRACE], drain: process.env[DRAIN] };

function makeQuery(steps: Step[]) {
	let closed = false;
	return {
		async *[Symbol.asyncIterator]() {
			for (const step of steps) {
				if ("delayMs" in step) {
					await new Promise((r) => setTimeout(r, step.delayMs));
				}
				if (closed) return;
				if (!("delayMs" in step)) yield step;
			}
		},
		close() {
			queryCloseCount += 1;
			closed = true;
		},
	};
}

mock.module("@anthropic-ai/claude-agent-sdk", () => ({
	query: () => makeQuery(scenario),
}));

function makeSpyEmitter() {
	const spy = {
		passthroughs: [] as object[],
		ends: 0,
		emitter: undefined as unknown as import("../emitter.js").SidecarEmitter,
	};
	spy.emitter = new Proxy(
		{},
		{
			get(_t, prop) {
				if (prop === "passthrough")
					return (_id: string, m: object) => spy.passthroughs.push(m);
				if (prop === "end")
					return () => {
						spy.ends += 1;
					};
				return () => undefined;
			},
		},
	) as import("../emitter.js").SidecarEmitter;
	return spy;
}

const MODEL = "claude-test";
const USAGE = { input_tokens: 1000, output_tokens: 500 };
const MODEL_USAGE = { [MODEL]: { contextWindow: 200_000 } };
const delay = (delayMs: number): Step => ({ delayMs });

function assistant(text: string): SDKMessage {
	return {
		type: "assistant",
		message: { role: "assistant", content: [{ type: "text", text }] },
		parent_tool_use_id: null,
		session_id: "s1",
		uuid: `a-${text}`,
	} as unknown as SDKMessage;
}
function assistantToolUse(id: string): SDKMessage {
	return {
		type: "assistant",
		message: {
			role: "assistant",
			content: [
				{ type: "tool_use", id, name: "Bash", input: { command: "x" } },
			],
		},
		parent_tool_use_id: null,
		session_id: "s1",
		uuid: `atu-${id}`,
	} as unknown as SDKMessage;
}
function toolResult(id: string): SDKMessage {
	return {
		type: "user",
		message: {
			role: "user",
			content: [{ type: "tool_result", tool_use_id: id, content: "ok" }],
		},
		parent_tool_use_id: null,
		session_id: "s1",
		uuid: `ur-${id}`,
	} as unknown as SDKMessage;
}
function completed(uuid: string): SDKMessage {
	return {
		type: "result",
		subtype: "success",
		result: "completed",
		terminal_reason: "completed",
		usage: USAGE,
		modelUsage: MODEL_USAGE,
		session_id: "s1",
		uuid,
	} as unknown as SDKMessage;
}
const sys = (subtype: string, extra: object, uuid: string): SDKMessage =>
	({
		type: "system",
		subtype,
		session_id: "s1",
		uuid,
		...extra,
	}) as unknown as SDKMessage;
const taskStarted = (id: string) =>
	sys(
		"task_started",
		{ task_id: id, tool_use_id: `tu-${id}`, parent_tool_use_id: null },
		`ts-${id}`,
	);
const taskNotification = (id: string) =>
	sys(
		"task_notification",
		{ task_id: id, status: "completed", output_file: "", summary: "done" },
		`tn-${id}`,
	);
const taskUpdated = (id: string, n: number) =>
	sys(
		"task_updated",
		{ task_id: id, patch: { status: "completed" } },
		`tu-${id}-${n}`,
	);

function params(): SendMessageParams {
	return {
		sessionId: "s1",
		prompt: "go",
		model: MODEL,
		cwd: undefined,
		resume: undefined,
		permissionMode: "bypassPermissions",
		effortLevel: undefined,
		fastMode: undefined,
	} as SendMessageParams;
}

let ClaudeSessionManager: typeof import("./session-manager.js").ClaudeSessionManager;
beforeAll(async () => {
	({ ClaudeSessionManager } = await import("./session-manager.js"));
});
afterEach(() => {
	scenario = [];
	queryCloseCount = 0;
	for (const [k, v] of [
		[GRACE, prev.grace],
		[DRAIN, prev.drain],
	] as const) {
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
});

const resultUuids = (spy: ReturnType<typeof makeSpyEmitter>) =>
	spy.passthroughs
		.filter((m) => (m as { type?: string }).type === "result")
		.map((m) => (m as { uuid?: string }).uuid);

describe("continuation grace vs long foreground tool", () => {
	test("(a) continuation with a tool in flight + only system events > grace: must NOT end or close", async () => {
		process.env[GRACE] = "30";
		scenario = [
			assistant("dispatching"),
			taskStarted("bg1"),
			completed("r-old"), // deferred
			taskNotification("bg1"), // drained -> grace armed
			assistantToolUse("fg1"), // continuation starts: long foreground tool
			delay(10),
			taskUpdated("bg1", 1), // system events only, re-arming the old code
			delay(40),
			taskUpdated("bg1", 2),
			delay(40), // > 2x grace, still no result for the tool
			toolResult("fg1"),
			assistant("survived"),
			completed("r-final"),
		];
		const spy = makeSpyEmitter();
		await new ClaudeSessionManager().sendMessage(
			"req-a",
			params(),
			spy.emitter,
		);

		expect(resultUuids(spy)).toEqual(["r-final"]); // stale r-old never replayed
		expect(spy.ends).toBe(1);
		const texts = spy.passthroughs
			.filter((m) => (m as { type?: string }).type === "assistant")
			.map((m) => JSON.stringify(m));
		expect(texts.some((t) => t.includes("survived"))).toBe(true);
	});

	test("(a2) the old turn is not ended while the tool runs", async () => {
		process.env[GRACE] = "30";
		let endsDuringTool = -1;
		let closesDuringTool = -1;
		scenario = [
			assistant("dispatching"),
			taskStarted("bg1"),
			completed("r-old"),
			taskNotification("bg1"),
			assistantToolUse("fg1"),
			taskUpdated("bg1", 1),
			delay(120), // 4x grace of silence while the tool runs
			toolResult("fg1"),
			completed("r-final"),
		];
		const spy = makeSpyEmitter();
		const timer = setTimeout(() => {
			endsDuringTool = spy.ends;
			closesDuringTool = queryCloseCount;
		}, 100);
		await new ClaudeSessionManager().sendMessage(
			"req-a2",
			params(),
			spy.emitter,
		);
		clearTimeout(timer);
		expect(endsDuringTool).toBe(0);
		expect(closesDuringTool).toBe(0);
	});

	test("(a3) streaming text (no tool) after the drain also stops the grace fallback", async () => {
		process.env[GRACE] = "30";
		scenario = [
			assistant("dispatching"),
			taskStarted("bg1"),
			completed("r-old"),
			taskNotification("bg1"),
			assistant("thinking"),
			taskUpdated("bg1", 1),
			delay(120),
			completed("r-final"),
		];
		const spy = makeSpyEmitter();
		await new ClaudeSessionManager().sendMessage(
			"req-a3",
			params(),
			spy.emitter,
		);
		expect(resultUuids(spy)).toEqual(["r-final"]);
		expect(spy.ends).toBe(1);
	});

	test("(b) no continuation at all: still falls back after the grace", async () => {
		process.env[GRACE] = "20";
		scenario = [
			assistant("dispatching"),
			taskStarted("bg1"),
			completed("r-old"),
			taskNotification("bg1"),
			delay(500), // silence; the fallback closes the query during this
		];
		const spy = makeSpyEmitter();
		await new ClaudeSessionManager().sendMessage(
			"req-b",
			params(),
			spy.emitter,
		);
		expect(spy.ends).toBe(1);
		expect(queryCloseCount).toBeGreaterThanOrEqual(1);
		expect(resultUuids(spy)).toEqual(["r-old"]);
	});

	test("(c) continuation finishes: exactly one terminal, the continuation's", async () => {
		process.env[GRACE] = "30";
		scenario = [
			assistant("dispatching"),
			taskStarted("bg1"),
			completed("r-old"),
			taskNotification("bg1"),
			assistantToolUse("fg1"),
			toolResult("fg1"),
			assistant("done"),
			completed("r-final"),
		];
		const spy = makeSpyEmitter();
		await new ClaudeSessionManager().sendMessage(
			"req-c",
			params(),
			spy.emitter,
		);
		expect(spy.ends).toBe(1);
		expect(resultUuids(spy)).toEqual(["r-final"]);
	});

	test("(d) continuation spawns a NEW bg task: defers again, grace restarts, ends on final", async () => {
		process.env[GRACE] = "30";
		scenario = [
			assistant("dispatching"),
			taskStarted("bg1"),
			completed("r-1"),
			taskNotification("bg1"),
			assistant("continuation 1"), // continuation started
			taskStarted("bg2"), // new background task resets the wait
			completed("r-2"), // deferred again
			delay(60),
			taskNotification("bg2"),
			assistant("continuation 2"),
			taskUpdated("bg2", 1),
			delay(100),
			completed("r-3"),
		];
		const spy = makeSpyEmitter();
		await new ClaudeSessionManager().sendMessage(
			"req-d",
			params(),
			spy.emitter,
		);
		expect(spy.ends).toBe(1);
		expect(resultUuids(spy)).toEqual(["r-3"]);
	});

	test("(d2) after a new bg task drains with NO second continuation, the grace fallback still fires", async () => {
		process.env[GRACE] = "20";
		scenario = [
			assistant("dispatching"),
			taskStarted("bg1"),
			completed("r-1"),
			taskNotification("bg1"),
			assistant("continuation 1"),
			taskStarted("bg2"),
			completed("r-2"),
			taskNotification("bg2"),
			delay(500), // no continuation 2
		];
		const spy = makeSpyEmitter();
		await new ClaudeSessionManager().sendMessage(
			"req-d2",
			params(),
			spy.emitter,
		);
		expect(spy.ends).toBe(1);
		expect(resultUuids(spy)).toEqual(["r-2"]);
		expect(queryCloseCount).toBeGreaterThanOrEqual(1);
	});

	test("a long shell waiter stays live across repeated polling alarms and the old deadline", async () => {
		process.env[DRAIN] = "40";
		const live = (...ids: string[]) =>
			sys(
				"background_tasks_changed",
				{
					tasks: ids.map((task_id) => ({
						task_id,
						task_type: "local_bash",
						description: task_id,
					})),
				},
				`live-${ids.join("-")}`,
			);
		scenario = [live("waiter"), completed("waiting")];
		for (const alarm of ["poll1", "poll2", "poll3"]) {
			scenario.push(
				assistant("checking capacity"),
				live("waiter", alarm),
				completed(`waiting-${alarm}`),
				delay(25),
				taskNotification(alarm),
				live("waiter"),
			);
		}
		scenario.push(
			taskNotification("waiter"),
			live(),
			assistant("finished"),
			completed("final"),
		);
		const spy = makeSpyEmitter();
		await new ClaudeSessionManager().sendMessage(
			"req-poll",
			params(),
			spy.emitter,
		);
		expect(
			spy.passthroughs.filter(
				(m) => (m as { subtype?: string }).subtype === "task_notification",
			),
		).toHaveLength(4);
		expect(resultUuids(spy)).toEqual(["final"]);
		expect(spy.ends).toBe(1);
		expect(queryCloseCount).toBe(1);
	});

	test("successive wake-ups survive the original drain deadline with no foreground tool", async () => {
		process.env[DRAIN] = "40";
		scenario = [
			taskStarted("alarm1"),
			completed("r-1"),
			delay(25),
			taskNotification("alarm1"),
			assistant("checking"),
			taskStarted("alarm2"),
			completed("r-2"),
			delay(90),
			taskNotification("alarm2"),
			assistant("checked again"),
			completed("r-final"),
		];
		const spy = makeSpyEmitter();
		await new ClaudeSessionManager().sendMessage(
			"req-wake",
			params(),
			spy.emitter,
		);
		expect(resultUuids(spy)).toEqual(["r-final"]);
		expect(spy.ends).toBe(1);
	});

	test("continuation starts before the last task settles and stays active beyond grace", async () => {
		process.env[GRACE] = "10";
		scenario = [
			taskStarted("a"),
			taskStarted("b"),
			completed("r-1"),
			taskNotification("a"),
			assistant("checking"),
			taskNotification("b"),
			delay(60),
			completed("r-final"),
		];
		const spy = makeSpyEmitter();
		await new ClaudeSessionManager().sendMessage(
			"req-overlap",
			params(),
			spy.emitter,
		);
		expect(resultUuids(spy)).toEqual(["r-final"]);
		expect(spy.ends).toBe(1);
	});

	test("drain timeout does not close the query while a tool call is in flight", async () => {
		process.env[GRACE] = "10";
		process.env[DRAIN] = "30";
		scenario = [
			assistant("dispatching"),
			taskStarted("bg1"),
			taskStarted("bg2"),
			completed("r-1"), // deferred with both tasks pending
			taskNotification("bg1"), // bg2 still pending
			assistantToolUse("fg1"),
			delay(100), // drain timer would fire here
			toolResult("fg1"),
			taskNotification("bg2"),
			assistant("after"),
			completed("r-final"),
		];
		const spy = makeSpyEmitter();
		await new ClaudeSessionManager().sendMessage(
			"req-drain",
			params(),
			spy.emitter,
		);
		expect(resultUuids(spy)).toEqual(["r-final"]);
		expect(spy.ends).toBe(1);
	});
});
