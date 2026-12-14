import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LocalLlmReadingProgress, ThreadMessageLike } from "@/lib/api";
import {
	isAwaitingFirstOutput,
	LocalReadingStatus,
} from "./local-reading-status";

const api = vi.hoisted(() => ({
	getLocalLlmReadingProgress: vi.fn(),
}));

vi.mock("@/lib/api", async () => {
	const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
	return {
		...actual,
		getLocalLlmReadingProgress: api.getLocalLlmReadingProgress,
	};
});

afterEach(() => {
	cleanup();
	api.getLocalLlmReadingProgress.mockReset();
});

function reading(read: number, total: number | null): LocalLlmReadingProgress {
	return { stage: "reading", read, total };
}

function message(
	role: ThreadMessageLike["role"],
	text?: string,
): ThreadMessageLike {
	return {
		role,
		content: text === undefined ? [] : [{ type: "text", text }],
	} as ThreadMessageLike;
}

describe("LocalReadingStatus", () => {
	it("shows the share of the conversation read so far", async () => {
		api.getLocalLlmReadingProgress.mockResolvedValue(reading(29_400, 70_000));
		render(<LocalReadingStatus sessionId="s1" active />);
		expect(
			await screen.findByText(/Reading the conversation… 42%/),
		).toBeTruthy();
		expect(api.getLocalLlmReadingProgress).toHaveBeenCalledWith("s1");
	});

	it("falls back to a token count without a known size", async () => {
		api.getLocalLlmReadingProgress.mockResolvedValue(reading(1_234, null));
		render(<LocalReadingStatus sessionId="s1" active />);
		expect(await screen.findByText(/1,234 tokens/)).toBeTruthy();
	});

	it("says when the model is loading", async () => {
		api.getLocalLlmReadingProgress.mockResolvedValue({
			stage: "loading",
			read: 0,
			total: null,
		});
		render(<LocalReadingStatus sessionId="s1" active />);
		expect(await screen.findByText(/Loading the local model/)).toBeTruthy();
	});

	it("renders nothing when the backend has nothing (cloud or generating)", async () => {
		api.getLocalLlmReadingProgress.mockResolvedValue(null);
		render(<LocalReadingStatus sessionId="s1" active />);
		await waitFor(() =>
			expect(api.getLocalLlmReadingProgress).toHaveBeenCalled(),
		);
		expect(screen.queryByTestId("local-reading-status")).toBeNull();
	});

	it("hides and stops asking once output started", async () => {
		api.getLocalLlmReadingProgress.mockResolvedValue(reading(10, 100));
		const { rerender } = render(<LocalReadingStatus sessionId="s1" active />);
		await screen.findByTestId("local-reading-status");
		rerender(<LocalReadingStatus sessionId="s1" active={false} />);
		expect(screen.queryByTestId("local-reading-status")).toBeNull();
		const calls = api.getLocalLlmReadingProgress.mock.calls.length;
		await new Promise((r) => setTimeout(r, 20));
		expect(api.getLocalLlmReadingProgress.mock.calls.length).toBe(calls);
	});
});

describe("isAwaitingFirstOutput", () => {
	it("is true until the reply has content", () => {
		expect(isAwaitingFirstOutput([message("user", "hi")])).toBe(true);
		expect(
			isAwaitingFirstOutput([message("user", "hi"), message("assistant")]),
		).toBe(true);
		expect(
			isAwaitingFirstOutput([
				message("user", "hi"),
				message("assistant", "Sure"),
			]),
		).toBe(false);
		expect(
			isAwaitingFirstOutput([
				message("assistant", "old reply"),
				message("user", "next"),
			]),
		).toBe(true);
	});
});
