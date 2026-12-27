import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNow } from "./hooks/use-now";
import { PlanLimitRow, type PlanRow } from "./plan-limits";

const START = Date.parse("2026-12-27T15:00:00Z");
const RESETS_AT = Date.parse("2026-12-27T19:50:00Z") / 1000;

const row: PlanRow = {
	id: "claude:work",
	provider: "claude",
	label: "Work",
	window: {
		usedPercent: 2,
		leftPercent: 98,
		label: "5h",
		resetsAt: RESETS_AT,
		expired: false,
	},
};

describe("plan limit countdown", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(START);
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("useNow ticks on its own while the data stays the same", () => {
		const { result } = renderHook(() => useNow(30_000));
		expect(result.current).toBe(START);
		act(() => {
			vi.advanceTimersByTime(5 * 60_000);
		});
		expect(result.current).toBe(START + 5 * 60_000);
	});

	it("useNow catches up immediately when the window regains focus", () => {
		const { result } = renderHook(() => useNow(30_000));
		vi.setSystemTime(START + 60 * 60_000); // e.g. Mac asleep, timers paused
		act(() => {
			window.dispatchEvent(new Event("focus"));
		});
		expect(result.current).toBe(START + 60 * 60_000);
	});

	it("the row's countdown follows the clock, not the last fetch", () => {
		function Live() {
			return <PlanLimitRow row={row} now={useNow(30_000)} />;
		}
		render(<Live />);
		expect(screen.getByText("4h 50m")).toBeTruthy();
		act(() => {
			vi.advanceTimersByTime(7 * 60_000);
		});
		expect(screen.getByText("4h 43m")).toBeTruthy();
	});

	it("drops the countdown once the reset moment has passed", () => {
		const { container, rerender } = render(
			<PlanLimitRow row={row} now={START} />,
		);
		expect(container.textContent).toContain("4h 50m");
		rerender(<PlanLimitRow row={row} now={RESETS_AT * 1000 + 1000} />);
		expect(container.textContent).not.toMatch(/\d+[hm]/);
		expect(container.textContent).toContain("98%");
	});
});
