import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ThreadMessageLike } from "./api";
import { helmorQueryKeys } from "./query-client";
import {
	__resetSessionThreadEvictionForTests,
	evictIdleSessionThreads,
	touchSessionThread,
} from "./session-thread-eviction";
import {
	getSessionThreadPaginationState,
	setSessionThreadPaginationState,
} from "./session-thread-pagination";

const NOW = 10_000_000;
const OLD = NOW - 60 * 60_000;

function threadKey(sessionId: string) {
	return [...helmorQueryKeys.sessionMessages(sessionId), "thread"];
}

function seed(client: QueryClient, sessionId: string, updatedAt = OLD) {
	client.setQueryData<ThreadMessageLike[]>(threadKey(sessionId), [], {
		updatedAt,
	});
}

function cachedIds(client: QueryClient) {
	return client
		.getQueryCache()
		.getAll()
		.map((q) => q.queryKey[1])
		.sort();
}

describe("evictIdleSessionThreads", () => {
	let client: QueryClient;
	beforeEach(() => {
		client = new QueryClient();
		__resetSessionThreadEvictionForTests();
	});
	afterEach(() => client.clear());

	it("keeps everything while under the budget", () => {
		seed(client, "a");
		seed(client, "b");
		expect(evictIdleSessionThreads(client, { maxIdle: 2, now: NOW })).toEqual(
			[],
		);
		expect(cachedIds(client)).toEqual(["a", "b"]);
	});

	it("evicts least-recently-used idle threads beyond the budget", () => {
		for (const id of ["a", "b", "c", "d"]) seed(client, id);
		touchSessionThread("a", OLD + 4);
		touchSessionThread("c", OLD + 3);
		touchSessionThread("d", OLD + 2);
		touchSessionThread("b", OLD + 1);
		const evicted = evictIdleSessionThreads(client, { maxIdle: 2, now: NOW });
		expect(evicted.sort()).toEqual(["b", "d"]);
		expect(cachedIds(client)).toEqual(["a", "c"]);
	});

	it("never evicts observed, protected, or recently written threads", () => {
		seed(client, "observed");
		seed(client, "protected");
		seed(client, "fresh", NOW - 1000);
		seed(client, "idle");
		const observer = new QueryObserver(client, {
			queryKey: threadKey("observed"),
			enabled: false,
		});
		const unsubscribe = observer.subscribe(() => {});
		const evicted = evictIdleSessionThreads(client, {
			maxIdle: 0,
			now: NOW,
			isProtected: (id) => id === "protected",
		});
		unsubscribe();
		expect(evicted).toEqual(["idle"]);
		expect(cachedIds(client)).toEqual(["fresh", "observed", "protected"]);
	});

	it("ignores non-thread queries and clears pagination for evicted ones", () => {
		seed(client, "a");
		client.setQueryData(helmorQueryKeys.workspaceSessions("w"), []);
		client.setQueryData(helmorQueryKeys.sessionMessages("a"), []);
		setSessionThreadPaginationState("a", {
			hasMore: true,
			loadedTailLimit: 400,
		});
		expect(evictIdleSessionThreads(client, { maxIdle: 0, now: NOW })).toEqual([
			"a",
		]);
		expect(client.getQueryData(threadKey("a"))).toBeUndefined();
		expect(client.getQueryData(helmorQueryKeys.sessionMessages("a"))).toEqual(
			[],
		);
		expect(client.getQueryData(helmorQueryKeys.workspaceSessions("w"))).toEqual(
			[],
		);
		expect(getSessionThreadPaginationState("a").hasMore).toBe(false);
	});
});
