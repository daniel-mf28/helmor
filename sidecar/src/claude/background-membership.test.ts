/**
 * `background_tasks_changed` handling: the SDK's level signal is the
 * authoritative live background set (REPLACE semantics, ambient entries are
 * not activity, order vs task_started unspecified, tasks may leave without
 * bookends). Older CLIs only send task_* edges — those stay the fallback.
 * The raw level event must never reach the pipeline.
 */

import { afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { SendMessageParams } from "../session-manager.js";
import { BackgroundTaskMembership } from "./background-membership.js";

let scenario: SDKMessage[] = [];
let hangAfterScenario = false;
let queryCloseCount = 0;
let yielded = 0;
const releases = new Set<() => void>();
const ENV_DRAIN = "HELMOR_CLAUDE_BG_DRAIN_TIMEOUT_MS";
const ENV_GRACE = "HELMOR_CLAUDE_BG_CONTINUATION_GRACE_MS";
const prevDrain = process.env[ENV_DRAIN];
const prevGrace = process.env[ENV_GRACE];

function makeQuery(
	messages: SDKMessage[],
	options?: { abortController?: AbortController },
) {
	let closed = false;
	let release: (() => void) | null = null;
	return {
		async *[Symbol.asyncIterator]() {
			for (const m of messages) {
				if (closed) return;
				yielded += 1;
				yield m;
			}
			if (!hangAfterScenario || closed) return;
			const heartbeat = setInterval(() => {}, 1000);
			const signal = options?.abortController?.signal;
			try {
				await new Promise<void>((resolve, reject) => {
					release = () => {
						if (release) releases.delete(release);
						resolve();
					};
					releases.add(release);
					const fail = () =>
						reject(new Error("Claude Code process aborted by user"));
					if (signal?.aborted) fail();
					signal?.addEventListener("abort", fail, { once: true });
				});
			} finally {
				clearInterval(heartbeat);
			}
		},
		close() {
			queryCloseCount += 1;
			closed = true;
			release?.();
		},
	};
}

mock.module("@anthropic-ai/claude-agent-sdk", () => ({
	query: (args: { options?: { abortController?: AbortController } }) =>
		makeQuery(scenario, args?.options),
}));

interface Spy {
	passthroughs: Record<string, unknown>[];
	ends: number;
	aborted: number;
	emitter: import("../emitter.js").SidecarEmitter;
}

function makeSpy(): Spy {
	const spy: Spy = {
		passthroughs: [],
		ends: 0,
		aborted: 0,
		emitter: undefined as unknown as import("../emitter.js").SidecarEmitter,
	};
	spy.emitter = new Proxy(
		{},
		{
			get(_t, prop) {
				if (prop === "passthrough")
					return (_id: string, m: Record<string, unknown>) =>
						spy.passthroughs.push(m);
				if (prop === "end")
					return () => {
						spy.ends += 1;
					};
				if (prop === "aborted")
					return () => {
						spy.aborted += 1;
					};
				return () => undefined;
			},
		},
	) as import("../emitter.js").SidecarEmitter;
	return spy;
}

const MODEL = "claude-test";
const sys = (subtype: string, extra: Record<string, unknown>, uuid: string) =>
	({
		type: "system",
		subtype,
		session_id: "s1",
		uuid,
		...extra,
	}) as unknown as SDKMessage;

let n = 0;
const level = (tasks: Array<{ id: string; ambient?: boolean }>) =>
	sys(
		"background_tasks_changed",
		{
			tasks: tasks.map((t) => ({
				task_id: t.id,
				task_type: "local_bash",
				description: t.id,
				...(t.ambient ? { ambient: true } : {}),
			})),
		},
		`lvl-${++n}`,
	);
const started = (id: string, extra: Record<string, unknown> = {}) =>
	sys(
		"task_started",
		{ task_id: id, tool_use_id: `tu-${id}`, ...extra },
		`ts-${id}`,
	);
const notified = (id: string) =>
	sys("task_notification", { task_id: id, status: "completed" }, `tn-${id}`);
const assistant = (text: string) =>
	({
		type: "assistant",
		message: { role: "assistant", content: [{ type: "text", text }] },
		parent_tool_use_id: null,
		session_id: "s1",
		uuid: `a-${text}`,
	}) as unknown as SDKMessage;
const completed = (uuid: string) =>
	({
		type: "result",
		subtype: "success",
		result: uuid,
		terminal_reason: "completed",
		usage: { input_tokens: 1, output_tokens: 1 },
		modelUsage: { [MODEL]: { contextWindow: 200_000 } },
		session_id: "s1",
		uuid,
	}) as unknown as SDKMessage;

const params = (): SendMessageParams =>
	({
		sessionId: "s1",
		prompt: "go",
		model: MODEL,
		permissionMode: "bypassPermissions",
	}) as SendMessageParams;

const resultUuids = (spy: Spy) =>
	spy.passthroughs.filter((m) => m.type === "result").map((m) => m.uuid);
const leakedLevel = (spy: Spy) =>
	spy.passthroughs.some((m) => m.subtype === "background_tasks_changed");

async function settles<T>(p: Promise<T>, label: string): Promise<T> {
	let t: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			p,
			new Promise<never>((_r, rej) => {
				t = setTimeout(() => rej(new Error(`${label} timed out`)), 1000);
			}),
		]);
	} finally {
		if (t) clearTimeout(t);
	}
}

let ClaudeSessionManager: typeof import("./session-manager.js").ClaudeSessionManager;
beforeAll(async () => {
	({ ClaudeSessionManager } = await import("./session-manager.js"));
});

afterEach(() => {
	for (const r of releases) r();
	releases.clear();
	scenario = [];
	hangAfterScenario = false;
	queryCloseCount = 0;
	yielded = 0;
	for (const [k, v] of [
		[ENV_DRAIN, prevDrain],
		[ENV_GRACE, prevGrace],
	] as const) {
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
});

describe("BackgroundTaskMembership", () => {
	test("level replaces the set and excludes ambient entries", () => {
		const m = new BackgroundTaskMembership();
		expect(m.apply(level([{ id: "a" }, { id: "w", ambient: true }]))).toBe(
			"added",
		);
		expect([...m.pending.keys()]).toEqual(["a"]);
		expect(m.apply(level([{ id: "b" }]))).toBe("added");
		expect([...m.pending.keys()]).toEqual(["b"]);
		expect(m.apply(level([]))).toBe("settled");
		expect(m.size).toBe(0);
	});

	test("after the first level, edges no longer change membership", () => {
		const m = new BackgroundTaskMembership();
		m.apply(level([]));
		expect(m.apply(started("late"))).toBe("none");
		expect(m.size).toBe(0);
		m.apply(level([{ id: "x" }]));
		m.apply(notified("x")); // level still lists it — wait for the level
		expect(m.size).toBe(1);
	});

	test("fallback edges: ambient / skip_transcript task_started is not tracked", () => {
		const m = new BackgroundTaskMembership();
		m.apply(started("w", { ambient: true }));
		m.apply(started("h", { skip_transcript: true }));
		expect(m.size).toBe(0);
		m.apply(started("t"));
		expect(m.size).toBe(1);
		m.apply(notified("t"));
		expect(m.size).toBe(0);
	});
});

describe("ClaudeSessionManager with background_tasks_changed", () => {
	test("level-only task (no task_started) keeps the query open; continuation ends the turn; no raw leak", async () => {
		scenario = [
			assistant("dispatching"),
			level([{ id: "bg1" }]),
			completed("r-intermediate"),
			level([]),
			assistant("synthesizing"),
			completed("r-final"),
		];
		const spy = makeSpy();
		await new ClaudeSessionManager().sendMessage("q1", params(), spy.emitter);
		expect(spy.ends).toBe(1);
		expect(resultUuids(spy)).toEqual(["r-final"]);
		expect(leakedLevel(spy)).toBe(false);
	});

	test("ambient-only level does not defer the completed result", async () => {
		hangAfterScenario = true;
		scenario = [
			level([{ id: "watch", ambient: true }]),
			started("watch", { ambient: true }),
			completed("r-done"),
		];
		const spy = makeSpy();
		await settles(
			new ClaudeSessionManager().sendMessage("q2", params(), spy.emitter),
			"ambient",
		);
		expect(spy.ends).toBe(1);
		expect(resultUuids(spy)).toEqual(["r-done"]);
		expect(leakedLevel(spy)).toBe(false);
	});

	test("level arriving before task_started (unspecified order) does not stall after the task leaves", async () => {
		hangAfterScenario = true;
		scenario = [
			level([{ id: "bg1" }]),
			level([]),
			started("bg1"), // late edge must not resurrect it
			completed("r-done"),
		];
		const spy = makeSpy();
		await settles(
			new ClaudeSessionManager().sendMessage("q3", params(), spy.emitter),
			"late edge",
		);
		expect(spy.ends).toBe(1);
		expect(resultUuids(spy)).toEqual(["r-done"]);
	});

	test("task leaves the level with no bookends: grace replays the deferred completed", async () => {
		process.env[ENV_DRAIN] = "60000";
		process.env[ENV_GRACE] = "5";
		hangAfterScenario = true;
		scenario = [
			started("bg1"),
			level([{ id: "bg1" }]),
			completed("r-deferred"),
			level([]),
		];
		const spy = makeSpy();
		await settles(
			new ClaudeSessionManager().sendMessage("q4", params(), spy.emitter),
			"no bookends",
		);
		expect(spy.ends).toBe(1);
		expect(resultUuids(spy)).toEqual(["r-deferred"]);
		expect(queryCloseCount).toBeGreaterThanOrEqual(1);
	});

	test("Stop during a level-held drain emits aborted, not end", async () => {
		process.env[ENV_DRAIN] = "60000";
		hangAfterScenario = true;
		scenario = [level([{ id: "bg1" }]), completed("r-deferred")];
		const spy = makeSpy();
		const manager = new ClaudeSessionManager();
		const turn = manager.sendMessage("q5", params(), spy.emitter);
		while (yielded < 2) await new Promise((r) => setTimeout(r, 1));
		await new Promise((r) => setTimeout(r, 5));
		await manager.stopSession("s1");
		await settles(turn, "stop");
		expect(spy.aborted).toBe(1);
		expect(spy.ends).toBe(0);
		expect(resultUuids(spy)).toEqual([]);
	});
});
