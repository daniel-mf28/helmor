/**
 * Bounded retention for inactive conversation threads.
 *
 * Every visited (or hover-prefetched) session leaves its full rendered
 * thread — potentially thousands of `ThreadMessageLike` objects after a
 * few "Load earlier" clicks — in the React Query cache for
 * `SESSION_GC_TIME` (1h) after its last observer unmounts. Scrubbing
 * through dozens of sessions therefore pins dozens of threads.
 *
 * The thread is fully recoverable: the DB is the source of truth and the
 * query refetches (tail-loaded) on the next mount. So we keep the most
 * recently used few warm for instant switches and drop the rest early.
 *
 * Never evicted:
 *   - entries with an observer (anything currently rendering/reading it)
 *   - entries mid-fetch
 *   - entries written recently (`recentWriteGraceMs`) — covers a stream's
 *     tail writes, optimistic user bubbles and fresh hover-prefetches
 *   - sessions the caller marks protected (selected / running / sending /
 *     awaiting permission or user input)
 */
import type { Query, QueryClient } from "@tanstack/react-query";
import { helmorQueryKeys } from "./query-client";
import { clearSessionThreadPaginationState } from "./session-thread-pagination";

/** Inactive threads kept warm for instant switching. */
export const DEFAULT_MAX_IDLE_SESSION_THREADS = 8;
/** Any cache write within this window keeps the thread. */
export const DEFAULT_RECENT_WRITE_GRACE_MS = 2 * 60_000;

const lastUsedAt = new Map<string, number>();

/** Record that a session's thread was just shown (LRU bookkeeping). */
export function touchSessionThread(sessionId: string, now = Date.now()) {
	lastUsedAt.delete(sessionId);
	lastUsedAt.set(sessionId, now);
}

function threadSessionId(query: Query): string | null {
	const key = query.queryKey;
	if (
		key.length === 3 &&
		key[0] === helmorQueryKeys.sessionMessages("")[0] &&
		typeof key[1] === "string" &&
		key[2] === "thread"
	) {
		return key[1];
	}
	return null;
}

export type EvictIdleSessionThreadsOptions = {
	isProtected?: (sessionId: string) => boolean;
	maxIdle?: number;
	recentWriteGraceMs?: number;
	now?: number;
};

/** Drop least-recently-used idle threads beyond `maxIdle`. Returns the
 *  evicted session ids. */
export function evictIdleSessionThreads(
	queryClient: QueryClient,
	{
		isProtected = () => false,
		maxIdle = DEFAULT_MAX_IDLE_SESSION_THREADS,
		recentWriteGraceMs = DEFAULT_RECENT_WRITE_GRACE_MS,
		now = Date.now(),
	}: EvictIdleSessionThreadsOptions = {},
): string[] {
	const cache = queryClient.getQueryCache();
	const idle: { sessionId: string; query: Query; usedAt: number }[] = [];
	// Forget timestamps for queries removed by normal GC or session deletion.
	const expired = new Set(lastUsedAt.keys());
	for (const query of cache.getAll()) {
		const sessionId = threadSessionId(query);
		if (!sessionId) continue;
		expired.delete(sessionId);
		const usedAt = Math.max(
			lastUsedAt.get(sessionId) ?? 0,
			query.state.dataUpdatedAt,
		);
		if (
			query.getObserversCount() > 0 ||
			query.state.fetchStatus !== "idle" ||
			now - query.state.dataUpdatedAt < recentWriteGraceMs ||
			isProtected(sessionId)
		) {
			continue;
		}
		idle.push({ sessionId, query, usedAt });
	}
	for (const id of expired) lastUsedAt.delete(id);
	const budget = Math.max(0, maxIdle);
	if (idle.length <= budget) return [];
	idle.sort((a, b) => b.usedAt - a.usedAt);
	const evicted: string[] = [];
	for (const { sessionId, query } of idle.slice(budget)) {
		cache.remove(query);
		clearSessionThreadPaginationState(sessionId);
		lastUsedAt.delete(sessionId);
		evicted.push(sessionId);
	}
	return evicted;
}

/** Test-only. */
export function __resetSessionThreadEvictionForTests() {
	lastUsedAt.clear();
}
