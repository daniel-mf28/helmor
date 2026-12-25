import { describe, expect, test } from "bun:test";
import {
	harness,
	IDLE_MS,
	params,
	runTurn,
	startTurn,
} from "./idle-release-harness.js";

describe("CodexAppServerManager idle release — lifecycle", () => {
	test("finished turn arms the idle check; quiet child is released", async () => {
		const h = harness();
		const server = await runTurn(h, "r1", params("s1"));
		expect(h.priv.idleTimers.has("s1")).toBe(true);

		// Still recently active → deferred, not killed, re-armed.
		expect(h.manager.tryReleaseIdle("s1")).toBe(false);
		expect(server.killed).toBe(false);
		expect(h.priv.idleTimers.has("s1")).toBe(true);

		server.goQuiet(IDLE_MS + 1);
		expect(h.manager.tryReleaseIdle("s1")).toBe(true);
		expect(server.killed).toBe(true);
		expect(h.priv.sessions.has("s1")).toBe(false);
	});

	test("next message re-spawns and resumes the same thread on demand", async () => {
		const h = harness();
		const first = await runTurn(h, "r1", params("s1"));
		first.goQuiet(IDLE_MS + 1);
		expect(h.manager.tryReleaseIdle("s1")).toBe(true);

		// Caller passes no resume id — the remembered thread is used.
		const second = await runTurn(h, "r2", params("s1"));
		expect(second).not.toBe(first);
		const resume = second.sent.find((r) => r.method === "thread/resume");
		expect(resume?.params.threadId).toBe("thr-1");
		expect(second.sent.some((r) => r.method === "thread/start")).toBe(false);
		const turnStart = second.sent.find((r) => r.method === "turn/start");
		expect(turnStart?.params.threadId).toBe("thr-1");
		expect(h.priv.releasedThreads.has("s1")).toBe(false);
		// Terminal events: each turn ended exactly once, nothing aborted.
		expect(h.events.filter((e) => e.type === "end")).toHaveLength(2);
		expect(h.events.some((e) => e.type === "aborted")).toBe(false);
	});

	test("a missing released thread never silently starts a blank chat", async () => {
		const h = harness();
		h.priv.releasedThreads.set("s1", "missing");
		await expect(
			h.manager.sendMessage("r1", params("s1"), h.emitter),
		).rejects.toThrow("thread not found");
		expect(h.servers[0]?.killed).toBe(true);
		expect(h.servers[0]?.sent.some((r) => r.method === "thread/start")).toBe(
			false,
		);
		expect(h.priv.releasedThreads.get("s1")).toBe("missing");
		expect(h.priv.turns.activeSessionIds()).toEqual([]);
	});

	test("caller-supplied resume id wins over the remembered one", async () => {
		const h = harness();
		const first = await runTurn(h, "r1", params("s1"));
		first.goQuiet(IDLE_MS + 1);
		h.manager.tryReleaseIdle("s1");
		const second = await runTurn(h, "r2", params("s1", { resume: "thr-db" }));
		const resume = second.sent.find((r) => r.method === "thread/resume");
		expect(resume?.params.threadId).toBe("thr-db");
	});

	test("idle sessions that were never released are reused, not respawned", async () => {
		const h = harness();
		const first = await runTurn(h, "r1", params("s1"));
		const again = await runTurn(h, "r2", params("s1"));
		expect(again).toBe(first);
		expect(h.servers).toHaveLength(1);
	});
});

describe("CodexAppServerManager idle release — never interrupts", () => {
	test("active turn: never released, even when quiet", async () => {
		const h = harness();
		await runTurn(h, "r1", params("s1"));
		const t = await startTurn(h, "r2", params("s1"));
		expect(h.priv.idleTimers.has("s1")).toBe(false); // cancelled on send
		t.server.goQuiet(IDLE_MS * 10);
		expect(h.manager.tryReleaseIdle("s1")).toBe(false);
		expect(t.server.killed).toBe(false);
		await t.server.fire("turn/completed", { turn: { id: t.turnId } });
		await t.done;
	});

	test("waiting on the user (parked question/approval): kept", async () => {
		const h = harness();
		const server = await runTurn(h, "r1", params("s1"));
		h.priv.pendingUserInputs.set("ui-1", { sessionId: "s1" });
		server.goQuiet(IDLE_MS + 1);
		expect(h.manager.tryReleaseIdle("s1")).toBe(false);
		expect(server.killed).toBe(false);
		h.priv.pendingUserInputs.delete("ui-1");
	});

	test("RPC awaiting a reply: kept", async () => {
		const h = harness();
		const server = await runTurn(h, "r1", params("s1"));
		server.pendingRequestCount = 1;
		server.goQuiet(IDLE_MS + 1);
		expect(h.manager.tryReleaseIdle("s1")).toBe(false);
		expect(server.killed).toBe(false);
	});

	test("goal-continuation turn Helmor didn't start: kept", async () => {
		const h = harness();
		const server = await runTurn(h, "r1", params("s1"));
		// Codex auto-spawns a continuation turn after our stream ended.
		await server.fire("turn/started", {
			threadId: "thr-1",
			turn: { id: "auto-1" },
		});
		server.goQuiet(IDLE_MS + 1);
		expect(h.manager.tryReleaseIdle("s1")).toBe(false);
		expect(server.killed).toBe(false);
	});

	test("goal set (active or paused): kept until cleared", async () => {
		const h = harness();
		const t = await startTurn(h, "r1", params("s1"));
		await t.server.fire("thread/goal/updated", {
			goal: { status: "paused", objective: "x" },
		});
		await t.server.fire("turn/completed", { turn: { id: t.turnId } });
		await t.done;
		t.server.goQuiet(IDLE_MS + 1);
		expect(h.manager.tryReleaseIdle("s1")).toBe(false);

		await t.server.fire("thread/goal/cleared", {});
		t.server.goQuiet(IDLE_MS + 1);
		expect(h.manager.tryReleaseIdle("s1")).toBe(true);
	});

	test("non-resumable (turn never completed — rollout may not exist): kept", async () => {
		const h = harness();
		const t = await startTurn(h, "r1", params("s1"));
		// Turn ends via a hard error rather than turn/completed.
		await t.server.fire("error", { error: { message: "boom" } });
		await t.done;
		t.server.goQuiet(IDLE_MS + 1);
		expect(h.manager.tryReleaseIdle("s1")).toBe(false);
		expect(t.server.killed).toBe(false);
	});

	test("sub-agents known: kept", async () => {
		const h = harness();
		const server = await runTurn(h, "r1", params("s1"));
		h.priv.sessions.get("s1").subAgentTracker.allThreadIds = () => ["sub-1"];
		server.goQuiet(IDLE_MS + 1);
		expect(h.manager.tryReleaseIdle("s1")).toBe(false);
	});

	test("Stop mid-turn: no idle timer armed for the torn-down context", async () => {
		const h = harness();
		const t = await startTurn(h, "r1", params("s1"));
		await h.manager.stopSession("s1");
		await t.done.catch(() => {});
		expect(h.priv.idleTimers.has("s1")).toBe(false);
		expect(h.manager.tryReleaseIdle("s1")).toBe(false);
		expect(h.priv.releasedThreads.has("s1")).toBe(false);
	});

	test("disabled (0): no timer is ever armed", async () => {
		const h = harness(0);
		await runTurn(h, "r1", params("s1"));
		expect(h.priv.idleTimers.has("s1")).toBe(false);
	});

	test("shutdown clears timers and remembered threads", async () => {
		const h = harness();
		const server = await runTurn(h, "r1", params("s1"));
		await runTurn(h, "r2", params("s2"));
		server.goQuiet(IDLE_MS + 1);
		h.manager.tryReleaseIdle("s1");
		await h.manager.shutdown();
		expect(h.priv.idleTimers.has("s2")).toBe(false);
		expect(h.priv.releasedThreads.size).toBe(0);
	});
});
