import { QueryClient } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	__resetStreamingStoreForTests,
	useStreamingStore,
} from "@/features/conversation/state/streaming-store";
import { helmorQueryKeys } from "@/lib/query-client";
import { __resetSessionThreadEvictionForTests } from "@/lib/session-thread-eviction";
import {
	SESSION_THREAD_EVICTION_DELAY_MS,
	sessionHasLiveStreamState,
	useSessionThreadEviction,
} from "./use-session-thread-eviction";

const key = (id: string) => [...helmorQueryKeys.sessionMessages(id), "thread"];

describe("useSessionThreadEviction", () => {
	let client: QueryClient;
	beforeEach(() => {
		vi.useFakeTimers();
		client = new QueryClient();
		__resetStreamingStoreForTests();
		__resetSessionThreadEvictionForTests();
	});
	afterEach(() => {
		vi.useRealTimers();
		client.clear();
	});

	it("protects sessions with live frontend stream state", () => {
		expect(sessionHasLiveStreamState("s1")).toBe(false);
		useStreamingStore.getState().markSendingState("session:s1");
		expect(sessionHasLiveStreamState("s1")).toBe(true);
	});

	it("trims idle threads after a switch but spares shown/busy/sending ones", () => {
		const old = Date.now() - 60 * 60_000;
		const ids = Array.from({ length: 14 }, (_, i) => `idle-${i}`);
		for (const id of [...ids, "shown", "busy", "sending"]) {
			client.setQueryData(key(id), [], { updatedAt: old });
		}
		useStreamingStore.getState().markSendingState("session:sending");
		renderHook(() =>
			useSessionThreadEviction({
				queryClient: client,
				displayedSessionId: "shown",
				busySessionIds: new Set(["busy"]),
			}),
		);
		vi.advanceTimersByTime(SESSION_THREAD_EVICTION_DELAY_MS + 1);
		const remaining = client
			.getQueryCache()
			.getAll()
			.map((q) => q.queryKey[1] as string);
		expect(remaining).toEqual(
			expect.arrayContaining(["shown", "busy", "sending"]),
		);
		expect(remaining.filter((id) => id.startsWith("idle-"))).toHaveLength(8);
	});
});
