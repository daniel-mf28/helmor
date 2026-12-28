/**
 * Regression for issue #891: backgrounded subagents never resumed the main
 * turn. The SDK signals a backgrounded task with an intermediate `result`
 * whose `terminal_reason === "background_requested"`, keeps the SAME query()
 * alive, then resumes via `task_notification` to a real terminal result.
 *
 * The old loop treated ANY `result` as terminal: it fired `end` on the pause
 * and `q.close()` tore the session down, so the later `task_notification` was
 * lost and the turn ended prematurely.
 *
 * Fix under test (`session-manager.ts`): a `background_requested` result is
 * filtered before passthrough — usage is still recorded via
 * `contextUsageUpdated`, but it never reaches the pipeline and never fires
 * `end`. The loop keeps draining until the genuinely terminal result.
 */

import { afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { SendMessageParams } from "../session-manager.js";

// The mocked query() returns whatever the active scenario holds. A single
// mocked binding (resolved at session-manager import time) reads this mutable
// outer variable so each test can swap the SDK message stream.
let scenario: (SDKMessage | Error)[] = [];
let hangAfterScenario = false;
let queryCloseCount = 0;
const releaseHangingQueries = new Set<() => void>();
const previousContinuationGrace =
	process.env.HELMOR_CLAUDE_BG_CONTINUATION_GRACE_MS;

function makeQuery(messages: (SDKMessage | Error)[]) {
	let closed = false;
	let releaseHang: (() => void) | null = null;
	return {
		async *[Symbol.asyncIterator]() {
			for (const m of messages) {
				if (closed) return;
				if (m instanceof Error) throw m;
				yield m;
			}
			if (hangAfterScenario && !closed) {
				// Keep Bun alive on Windows while waiting for the unref'd grace timer.
				const heartbeat = setInterval(() => {}, 1000);
				try {
					await new Promise<void>((resolve) => {
						const release = () => {
							releaseHangingQueries.delete(release);
							resolve();
						};
						releaseHang = release;
						releaseHangingQueries.add(release);
					});
				} finally {
					clearInterval(heartbeat);
					if (releaseHang) releaseHangingQueries.delete(releaseHang);
				}
			}
		},
		close() {
			queryCloseCount += 1;
			closed = true;
			releaseHang?.();
		},
	};
}

mock.module("@anthropic-ai/claude-agent-sdk", () => ({
	query: () => makeQuery(scenario),
}));

interface EmitterSpy {
	passthroughs: object[];
	contextUsageUpdates: number;
	errors: string[];
	ends: number;
	emitter: import("../emitter.js").SidecarEmitter;
}

function makeSpyEmitter(): EmitterSpy {
	const spy: EmitterSpy = {
		passthroughs: [],
		contextUsageUpdates: 0,
		errors: [],
		ends: 0,
		emitter: undefined as unknown as import("../emitter.js").SidecarEmitter,
	};
	// Proxy: record the methods we assert on, no-op everything else so an
	// incidental call (e.g. logging) can't blow up the test.
	spy.emitter = new Proxy(
		{},
		{
			get(_t, prop) {
				if (prop === "passthrough") {
					return (_id: string, message: object) =>
						spy.passthroughs.push(message);
				}
				if (prop === "contextUsageUpdated") {
					return () => {
						spy.contextUsageUpdates += 1;
					};
				}
				if (prop === "error") {
					return (_id: string, message: string) => spy.errors.push(message);
				}
				if (prop === "end") {
					return () => {
						spy.ends += 1;
					};
				}
				return () => undefined;
			},
		},
	) as import("../emitter.js").SidecarEmitter;
	return spy;
}

const MODEL = "claude-test";
// Shape buildClaudeStoredMeta needs to return non-null so the pause records usage.
const USAGE = { input_tokens: 1000, output_tokens: 500 };
const MODEL_USAGE = { [MODEL]: { contextWindow: 200_000 } };

function assistant(text: string): SDKMessage {
	return {
		type: "assistant",
		message: { role: "assistant", content: [{ type: "text", text }] },
		parent_tool_use_id: null,
		session_id: "s1",
		uuid: `a-${text}`,
	} as unknown as SDKMessage;
}

function result(
	terminalReason: string,
	uuid = `r-${terminalReason}`,
): SDKMessage {
	return {
		type: "result",
		subtype: "success",
		result: terminalReason,
		terminal_reason: terminalReason,
		usage: USAGE,
		modelUsage: MODEL_USAGE,
		session_id: "s1",
		uuid,
	} as unknown as SDKMessage;
}

function taskNotification(taskId = "t1"): SDKMessage {
	return {
		type: "system",
		subtype: "task_notification",
		task_id: taskId,
		status: "completed",
		output_file: "",
		summary: "done",
		session_id: "s1",
		uuid: `tn-${taskId}`,
	} as unknown as SDKMessage;
}

function taskStarted(taskId = "t1"): SDKMessage {
	return {
		type: "system",
		subtype: "task_started",
		task_id: taskId,
		tool_use_id: `tu-${taskId}`,
		parent_tool_use_id: null,
		session_id: "s1",
		uuid: `ts-${taskId}`,
	} as unknown as SDKMessage;
}

function taskUpdated(taskId = "t1", status = "completed"): SDKMessage {
	return {
		type: "system",
		subtype: "task_updated",
		task_id: taskId,
		patch: { status },
		session_id: "s1",
		uuid: `tu-${taskId}-${status}`,
	} as unknown as SDKMessage;
}

function baseParams(): SendMessageParams {
	return {
		sessionId: "s1",
		prompt: "research X in the background then synthesize",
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
	for (const release of releaseHangingQueries) release();
	releaseHangingQueries.clear();
	scenario = [];
	hangAfterScenario = false;
	queryCloseCount = 0;
	if (previousContinuationGrace === undefined) {
		delete process.env.HELMOR_CLAUDE_BG_CONTINUATION_GRACE_MS;
	} else {
		process.env.HELMOR_CLAUDE_BG_CONTINUATION_GRACE_MS =
			previousContinuationGrace;
	}
});

async function expectSettles<T>(
	promise: Promise<T>,
	label: string,
): Promise<T> {
	let timeout: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_resolve, reject) => {
				timeout = setTimeout(
					() => reject(new Error(`${label} timed out`)),
					500,
				);
			}),
		]);
	} finally {
		if (timeout) clearTimeout(timeout);
	}
}

describe("ClaudeSessionManager backgrounded-task resume (#891)", () => {
	test("filters the pause result, resumes, and ends exactly once", async () => {
		scenario = [
			assistant("starting"),
			result("background_requested"),
			taskNotification(),
			assistant("synthesizing"),
			result("completed"),
		];
		const spy = makeSpyEmitter();
		const manager = new ClaudeSessionManager();

		await manager.sendMessage("req-1", baseParams(), spy.emitter);

		// Exactly one terminal end — NOT one per result.
		expect(spy.ends).toBe(1);

		// The pause result is never passed into the pipeline.
		const passedReasons = spy.passthroughs
			.map((m) => (m as { terminal_reason?: string }).terminal_reason)
			.filter(Boolean);
		expect(passedReasons).not.toContain("background_requested");
		expect(passedReasons).toContain("completed");

		// Continuation flows through: task_notification + the post-resume assistant.
		const subtypes = spy.passthroughs.map(
			(m) => (m as { subtype?: string }).subtype,
		);
		expect(subtypes).toContain("task_notification");
		const assistantTexts = spy.passthroughs
			.filter((m) => (m as { type?: string }).type === "assistant")
			.map(
				(m) =>
					(m as { message?: { content?: { text?: string }[] } }).message
						?.content?.[0]?.text,
			);
		expect(assistantTexts).toContain("synthesizing");

		// Usage recorded at both the pause and the terminal result.
		expect(spy.contextUsageUpdates).toBeGreaterThanOrEqual(2);
	});

	test("SDK closing after a pause reports interrupted monitoring", async () => {
		scenario = [assistant("starting"), result("background_requested")];
		const spy = makeSpyEmitter();
		const manager = new ClaudeSessionManager();

		await manager.sendMessage("req-2", baseParams(), spy.emitter);

		expect(spy.ends).toBe(0);
		expect(spy.errors).toHaveLength(1);
		const passedReasons = spy.passthroughs
			.map((m) => (m as { terminal_reason?: string }).terminal_reason)
			.filter(Boolean);
		expect(passedReasons).not.toContain("background_requested");
	});
});

describe("ClaudeSessionManager run_in_background drain (completed with pending bg tasks)", () => {
	const completedResultCount = (spy: EmitterSpy) =>
		spy.passthroughs.filter(
			(m) =>
				(m as { type?: string }).type === "result" &&
				(m as { terminal_reason?: string }).terminal_reason === "completed",
		).length;

	// Recorded contract (claude 2.1.205, .agent-contexts/bg-drain-contract):
	// after `task_notification` the CLI re-invokes the main agent on the SAME
	// query (the continuation may even use tools) and then emits a SECOND,
	// genuinely terminal `completed`. Replaying the deferred `completed` at
	// notification time — the pre-fix behavior — killed that continuation.
	test("keeps draining after task_notification: the continuation passes through and the SECOND completed ends the turn", async () => {
		scenario = [
			assistant("dispatching"),
			taskStarted("bg1"),
			result("completed", "r-intermediate"), // bg1 still pending — deferred
			taskNotification("bg1"), // bg1 settles; continuation follows
			assistant("synthesizing"),
			result("completed", "r-final"), // genuinely terminal
		];
		const spy = makeSpyEmitter();
		await new ClaudeSessionManager().sendMessage(
			"req-bg-1",
			baseParams(),
			spy.emitter,
		);

		// One terminal end — the intermediate `completed` must not fire it.
		expect(spy.ends).toBe(1);
		// Only one `completed` reaches the pipeline (one result per turn) and it
		// is the CONTINUATION's result, not the stale deferred one.
		expect(completedResultCount(spy)).toBe(1);
		const completed = spy.passthroughs.find(
			(m) => (m as { type?: string }).type === "result",
		);
		expect((completed as { uuid?: string }).uuid).toBe("r-final");
		// The continuation (the synthesis the user actually asked for) survives.
		const texts = spy.passthroughs
			.filter((m) => (m as { type?: string }).type === "assistant")
			.map(
				(m) =>
					(m as { message?: { content?: { text?: string }[] } }).message
						?.content?.[0]?.text,
			);
		expect(texts).toContain("synthesizing");
		// Usage recorded at the deferred pause and at the terminal result.
		expect(spy.contextUsageUpdates).toBeGreaterThanOrEqual(2);
	});

	test("continuation that spawns ANOTHER bg task re-defers and ends on the final completed", async () => {
		scenario = [
			assistant("dispatching"),
			taskStarted("bg1"),
			result("completed", "r-c1"), // deferred (bg1 pending)
			taskNotification("bg1"),
			assistant("first continuation"),
			taskStarted("bg2"), // continuation fans out again
			result("completed", "r-c2"), // deferred (bg2 pending)
			taskNotification("bg2"),
			assistant("final synthesis"),
			result("completed", "r-c3"), // genuinely terminal
		];
		const spy = makeSpyEmitter();
		await new ClaudeSessionManager().sendMessage(
			"req-bg-refan",
			baseParams(),
			spy.emitter,
		);

		expect(spy.ends).toBe(1);
		expect(completedResultCount(spy)).toBe(1);
		const completed = spy.passthroughs.find(
			(m) => (m as { type?: string }).type === "result",
		);
		expect((completed as { uuid?: string }).uuid).toBe("r-c3");
	});

	test("waits for ALL of several bg tasks before ending", async () => {
		scenario = [
			assistant("dispatch 3"),
			taskStarted("a"),
			taskStarted("b"),
			taskStarted("c"),
			result("completed"), // pending {a,b,c} — deferred
			taskNotification("a"),
			result("completed"), // pending {b,c} — deferred
			taskNotification("b"),
			taskNotification("c"), // pending now empty
			assistant("all settled"),
			result("completed"), // terminal
		];
		const spy = makeSpyEmitter();
		await new ClaudeSessionManager().sendMessage(
			"req-bg-2",
			baseParams(),
			spy.emitter,
		);

		expect(spy.ends).toBe(1);
		expect(completedResultCount(spy)).toBe(1); // only the final completed
		const notifs = spy.passthroughs.filter(
			(m) => (m as { subtype?: string }).subtype === "task_notification",
		);
		expect(notifs).toHaveLength(3);
	});

	test("reports an interruption when SDK ends the iterator before the notification arrives", async () => {
		scenario = [
			assistant("dispatching"),
			taskStarted("bg1"),
			result("completed"), // deferred; iterator then ends without a notification
		];
		const spy = makeSpyEmitter();
		await new ClaudeSessionManager().sendMessage(
			"req-bg-3",
			baseParams(),
			spy.emitter,
		);

		expect(spy.ends).toBe(0);
		expect(spy.errors).toHaveLength(1);
		expect(spy.errors[0]).toContain("Scheduled checks may have stopped");
		expect(spy.errors[0]).toContain("bg1");
		expect(completedResultCount(spy)).toBe(0);
		expect(queryCloseCount).toBe(1);
	});

	test("unexpected SDK abort during a continuation reports the failure and discards stale success", async () => {
		scenario = [
			taskStarted("bg1"),
			result("completed"),
			taskNotification("bg1"),
			assistant("checking"),
			new Error("process aborted with exit code 137"),
		];
		const spy = makeSpyEmitter();
		await new ClaudeSessionManager().sendMessage(
			"req-bg-disconnect",
			baseParams(),
			spy.emitter,
		);
		expect(spy.errors).toHaveLength(1);
		expect(spy.errors[0]).toContain("exit code 137");
		expect(spy.ends).toBe(0);
		expect(completedResultCount(spy)).toBe(0);
		expect(queryCloseCount).toBe(1);
	});

	test("error terminal is NOT deferred even with a bg task pending", async () => {
		scenario = [
			assistant("dispatching"),
			taskStarted("bg1"),
			result("max_turns"), // non-`completed` terminal — must end immediately
		];
		const spy = makeSpyEmitter();
		await new ClaudeSessionManager().sendMessage(
			"req-bg-4",
			baseParams(),
			spy.emitter,
		);

		expect(spy.ends).toBe(1);
		const reasons = spy.passthroughs
			.map((m) => (m as { terminal_reason?: string }).terminal_reason)
			.filter(Boolean);
		expect(reasons).toContain("max_turns"); // passed through, not deferred
	});

	test("grace fallback: notification drains the last task but NO continuation ever arrives — deferred completed is replayed after the grace", async () => {
		process.env.HELMOR_CLAUDE_BG_CONTINUATION_GRACE_MS = "5";
		hangAfterScenario = true;
		scenario = [
			assistant("dispatching"),
			taskStarted("bg1"),
			result("completed"),
			taskNotification("bg1"),
		];
		const spy = makeSpyEmitter();
		await expectSettles(
			new ClaudeSessionManager().sendMessage(
				"req-bg-notify-close",
				baseParams(),
				spy.emitter,
			),
			"task_notification drain",
		);

		expect(spy.ends).toBe(1);
		expect(queryCloseCount).toBeGreaterThanOrEqual(1);
		expect(completedResultCount(spy)).toBe(1);
		expect(
			spy.passthroughs.some(
				(m) => (m as { subtype?: string }).subtype === "task_notification",
			),
		).toBe(true);
	});

	test("grace fallback: killed task_updated drains the last pending task without notification or continuation", async () => {
		process.env.HELMOR_CLAUDE_BG_CONTINUATION_GRACE_MS = "5";
		hangAfterScenario = true;
		scenario = [
			assistant("dispatching"),
			taskStarted("bg1"),
			result("completed"),
			taskUpdated("bg1", "killed"),
		];
		const spy = makeSpyEmitter();
		await expectSettles(
			new ClaudeSessionManager().sendMessage(
				"req-bg-killed-close",
				baseParams(),
				spy.emitter,
			),
			"killed task_updated drain",
		);

		expect(spy.ends).toBe(1);
		expect(queryCloseCount).toBeGreaterThanOrEqual(1);
		expect(completedResultCount(spy)).toBe(1);
		expect(
			spy.passthroughs.some(
				(m) => (m as { subtype?: string }).subtype === "task_updated",
			),
		).toBe(true);
	});

	test("system-only drips after the drain do NOT cancel the grace fallback", async () => {
		process.env.HELMOR_CLAUDE_BG_CONTINUATION_GRACE_MS = "5";
		hangAfterScenario = true;
		scenario = [
			assistant("dispatching"),
			taskStarted("bg1"),
			result("completed"),
			taskUpdated("bg1", "completed"), // drains pending without notification
			taskUpdated("bg1", "completed"), // #922's motivating drip
			taskUpdated("bg1", "completed"),
		];
		const spy = makeSpyEmitter();
		await expectSettles(
			new ClaudeSessionManager().sendMessage(
				"req-bg-drip",
				baseParams(),
				spy.emitter,
			),
			"task_updated drips",
		);

		expect(spy.ends).toBe(1);
		expect(queryCloseCount).toBeGreaterThanOrEqual(1);
		expect(completedResultCount(spy)).toBe(1);
	});

	test("deferred completed replay is idempotent when another completed result arrives before finalization", async () => {
		const firstCompleted = {
			...result("completed"),
			uuid: "r-completed-first-0-0",
		} as SDKMessage;
		const secondCompleted = {
			...result("completed"),
			uuid: "r-completed-second-0-0",
		} as SDKMessage;
		scenario = [
			assistant("dispatching"),
			taskStarted("bg1"),
			firstCompleted,
			secondCompleted,
			taskNotification("bg1"),
		];
		const spy = makeSpyEmitter();
		await new ClaudeSessionManager().sendMessage(
			"req-bg-idempotent",
			baseParams(),
			spy.emitter,
		);

		expect(spy.ends).toBe(1);
		expect(queryCloseCount).toBe(1);
		const completedResults = spy.passthroughs.filter(
			(m) =>
				(m as { type?: string }).type === "result" &&
				(m as { terminal_reason?: string }).terminal_reason === "completed",
		);
		expect(completedResults).toHaveLength(1);
		expect((completedResults[0] as { uuid?: string }).uuid).toBe(
			"r-completed-second-0-0",
		);
		expect(spy.contextUsageUpdates).toBeGreaterThanOrEqual(3);
	});
});
