import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	nextVisitedTerminals,
	shouldMountTerminalPanel,
	useExitedTerminalSessionIds,
} from "./terminal-mount-policy";
import {
	__resetTerminalSessionsForTests,
	ensureTerminal,
} from "./terminal-session-store";

const apiMocks = vi.hoisted(() => ({
	spawnTerminal: vi.fn(),
	stopTerminal: vi.fn(),
	setTerminalSessionBusy: vi.fn(() => Promise.resolve()),
	resizeTerminal: vi.fn(),
	writeTerminalStdin: vi.fn(),
}));
vi.mock("@/lib/api", () => apiMocks);

describe("nextVisitedTerminals", () => {
	const a = { sessionId: "a", workspaceId: "w1" };
	const b = { sessionId: "b", workspaceId: "w1" };
	const c = { sessionId: "c", workspaceId: "w2" };

	it("adds the visible terminal once", () => {
		const once = nextVisitedTerminals([], "w1", a);
		expect(once).toEqual([a]);
		expect(nextVisitedTerminals(once, "w1", a)).toBe(once);
	});

	it("drops visits from other workspaces", () => {
		expect(nextVisitedTerminals([a, b], "w2", c)).toEqual([c]);
	});

	it("keeps visits while the workspace is unknown", () => {
		const prev = [a, c];
		expect(nextVisitedTerminals(prev, null, null)).toBe(prev);
	});
});

describe("shouldMountTerminalPanel", () => {
	const visited = new Set(["live", "done"]);
	const exited = new Set(["done", "visible-done"]);

	it("keeps the visible terminal mounted even when exited", () => {
		expect(
			shouldMountTerminalPanel("visible-done", "visible-done", visited, exited),
		).toBe(true);
	});

	it("keeps hidden live terminals mounted", () => {
		expect(shouldMountTerminalPanel("live", null, visited, exited)).toBe(true);
	});

	it("releases hidden exited and never-visited terminals", () => {
		expect(shouldMountTerminalPanel("done", null, visited, exited)).toBe(false);
		expect(shouldMountTerminalPanel("other", null, visited, exited)).toBe(
			false,
		);
	});
});

describe("useExitedTerminalSessionIds", () => {
	afterEach(() => {
		__resetTerminalSessionsForTests();
		vi.clearAllMocks();
	});

	it("tracks sessions that exit", async () => {
		let emit: ((event: unknown) => void) | null = null;
		apiMocks.spawnTerminal.mockImplementation((...args: unknown[]) => {
			emit = args[3] as (event: unknown) => void;
			return Promise.resolve();
		});
		ensureTerminal("r", "w1", "s1", null, null);
		const { result } = renderHook(() => useExitedTerminalSessionIds("w1"));
		expect(result.current.has("s1")).toBe(false);
		act(() => emit?.({ type: "exited", code: 0 }));
		expect(result.current.has("s1")).toBe(true);
	});
});
