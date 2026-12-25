import type { QueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useStreamingStore } from "@/features/conversation/state/streaming-store";
import {
	evictIdleSessionThreads,
	touchSessionThread,
} from "@/lib/session-thread-eviction";
import { getComposerContextKey } from "@/lib/workspace-helpers";

/** Settle delay after a switch before trimming, so rapid scrubbing and the
 *  outgoing pane's unmount finish first. */
export const SESSION_THREAD_EVICTION_DELAY_MS = 10_000;
/** Periodic sweep so threads that only aged past the write-grace window
 *  (e.g. a background stream that finished) are trimmed without a switch. */
export const SESSION_THREAD_EVICTION_INTERVAL_MS = 5 * 60_000;

/** True when the frontend still holds live per-session stream state that
 *  writes into the thread cache (sending, permission/user-input prompts,
 *  active stop handle). */
export function sessionHasLiveStreamState(sessionId: string): boolean {
	const state = useStreamingStore.getState();
	const key = getComposerContextKey(null, sessionId);
	return (
		state.sendingContextKeys.has(key) ||
		key in state.activeSessionByContext ||
		(state.pendingPermissionsByContext[key]?.length ?? 0) > 0 ||
		state.pendingUserInputByContext[key] != null ||
		state.userInputResponsePendingByContext[key] === true ||
		(state.activeTasksBySession[sessionId]?.length ?? 0) > 0
	);
}

/** Trim inactive conversation threads from the query cache (see
 *  `session-thread-eviction`). Displayed + running sessions are protected. */
export function useSessionThreadEviction({
	queryClient,
	displayedSessionId,
	busySessionIds,
}: {
	queryClient: QueryClient;
	displayedSessionId: string | null;
	busySessionIds: ReadonlySet<string>;
}) {
	const latestRef = useRef({ queryClient, displayedSessionId, busySessionIds });
	latestRef.current = { queryClient, displayedSessionId, busySessionIds };
	const runRef = useRef(() => {
		const {
			queryClient: client,
			displayedSessionId: shown,
			busySessionIds: busy,
		} = latestRef.current;
		evictIdleSessionThreads(client, {
			isProtected: (id) =>
				id === shown || busy.has(id) || sessionHasLiveStreamState(id),
		});
	});

	useEffect(() => {
		const interval = window.setInterval(
			() => runRef.current(),
			SESSION_THREAD_EVICTION_INTERVAL_MS,
		);
		return () => window.clearInterval(interval);
	}, []);

	useEffect(() => {
		if (!displayedSessionId) return;
		touchSessionThread(displayedSessionId);
		const timer = window.setTimeout(
			() => runRef.current(),
			SESSION_THREAD_EVICTION_DELAY_MS,
		);
		return () => {
			// Leaving a session counts as its last use too.
			touchSessionThread(displayedSessionId);
			window.clearTimeout(timer);
		};
	}, [displayedSessionId]);
}
