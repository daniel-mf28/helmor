import { describe, expect, test } from "bun:test";
import {
	CODEX_IDLE_RELEASE_ENV,
	DEFAULT_CODEX_IDLE_RELEASE_MS,
	type IdleReleaseSnapshot,
	IdleTimers,
	idleReleaseBlocker,
	isGoalPresent,
	MIN_CODEX_IDLE_RELEASE_MS,
	resolveIdleReleaseMs,
	type TimerApi,
} from "./idle-release.js";

const IDLE_MS = 60_000;

const idleSnapshot: IdleReleaseSnapshot = {
	hasRegisteredTurn: false,
	hasTurnPromise: false,
	activeTurnId: null,
	activeRequestId: null,
	steerInFlight: false,
	pendingUserPrompts: 0,
	pendingRpcs: 0,
	providerThreadId: "thr-1",
	completedTurns: 1,
	goalPresent: false,
	subAgentThreads: 0,
	serverKilled: false,
	msSinceActivity: IDLE_MS,
};

describe("idleReleaseBlocker", () => {
	test("quiet, resumable, finished session is releasable", () => {
		expect(idleReleaseBlocker(idleSnapshot, IDLE_MS)).toBeNull();
	});

	const cases: Array<[string, Partial<IdleReleaseSnapshot>, string]> = [
		[
			"registered turn (incl. startup)",
			{ hasRegisteredTurn: true },
			"active-turn",
		],
		["parked turn promise", { hasTurnPromise: true }, "active-turn"],
		["untracked goal-continuation turn", { activeTurnId: "t" }, "active-turn"],
		["stream still owns ctx", { activeRequestId: "r" }, "active-turn"],
		["steer RPC in flight", { steerInFlight: true }, "steer-in-flight"],
		[
			"approval / question waiting",
			{ pendingUserPrompts: 1 },
			"waiting-for-user",
		],
		["RPC awaiting reply", { pendingRpcs: 1 }, "rpc-in-flight"],
		["no thread id", { providerThreadId: null }, "no-thread"],
		["no completed turn yet", { completedTurns: 0 }, "no-completed-turn"],
		["goal set", { goalPresent: true }, "goal-present"],
		["sub-agents known", { subAgentThreads: 2 }, "subagents"],
		["recent output", { msSinceActivity: IDLE_MS - 1 }, "recent-activity"],
		[
			"NaN activity is not idle",
			{ msSinceActivity: Number.NaN },
			"recent-activity",
		],
		["already killed", { serverKilled: true }, "already-gone"],
	];
	for (const [name, patch, expected] of cases) {
		test(`blocks: ${name}`, () => {
			expect(idleReleaseBlocker({ ...idleSnapshot, ...patch }, IDLE_MS)).toBe(
				expected as never,
			);
		});
	}
});

describe("resolveIdleReleaseMs", () => {
	const env = (v?: string) => ({ [CODEX_IDLE_RELEASE_ENV]: v });
	test("unset / blank / garbage / negative → default", () => {
		for (const v of [undefined, "", "  ", "abc", "-5", "Infinity"]) {
			expect(resolveIdleReleaseMs(env(v))).toBe(DEFAULT_CODEX_IDLE_RELEASE_MS);
		}
	});
	test("0 disables", () => {
		expect(resolveIdleReleaseMs(env("0"))).toBe(0);
	});
	test("tiny values clamp to the floor; normal values pass through", () => {
		expect(resolveIdleReleaseMs(env("10"))).toBe(MIN_CODEX_IDLE_RELEASE_MS);
		expect(resolveIdleReleaseMs(env("120000"))).toBe(120_000);
	});
});

describe("isGoalPresent", () => {
	test("finished / absent goals are not present", () => {
		expect(isGoalPresent(null)).toBe(false);
		expect(isGoalPresent({ status: "complete" })).toBe(false);
		expect(isGoalPresent({ status: "Completed" })).toBe(false);
	});
	test("active, paused and unknown shapes are present (conservative)", () => {
		expect(isGoalPresent({ status: "active" })).toBe(true);
		expect(isGoalPresent({ status: "paused" })).toBe(true);
		expect(isGoalPresent({ objective: "x" })).toBe(true);
	});
});

function fakeTimers() {
	let next = 1;
	const live = new Map<number, () => void>();
	const api: TimerApi = {
		setTimeout(fn) {
			const id = next++;
			live.set(id, fn);
			return id;
		},
		clearTimeout(h) {
			live.delete(h as number);
		},
	};
	return {
		api,
		live,
		fireAll() {
			const fns = [...live.values()];
			live.clear();
			for (const fn of fns) fn();
		},
	};
}

describe("IdleTimers", () => {
	test("schedule replaces, cancel clears, fire calls back once", () => {
		const t = fakeTimers();
		const fired: string[] = [];
		const timers = new IdleTimers(1000, (id) => fired.push(id), t.api);
		timers.schedule("a");
		timers.schedule("a");
		expect(t.live.size).toBe(1);
		timers.schedule("b");
		timers.cancel("b");
		expect(timers.has("b")).toBe(false);
		t.fireAll();
		expect(fired).toEqual(["a"]);
		expect(timers.has("a")).toBe(false);
	});
	test("idleMs 0 is inert", () => {
		const t = fakeTimers();
		const timers = new IdleTimers(0, () => {}, t.api);
		timers.schedule("a");
		expect(timers.enabled).toBe(false);
		expect(t.live.size).toBe(0);
	});
	test("clear drops everything", () => {
		const t = fakeTimers();
		const timers = new IdleTimers(1000, () => {}, t.api);
		timers.schedule("a");
		timers.schedule("b");
		timers.clear();
		expect(t.live.size).toBe(0);
	});
});
