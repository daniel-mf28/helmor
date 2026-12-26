import { describe, expect, it } from "vitest";
import type { StorageStats } from "@/lib/api";
import { repoShares } from "./storage";

const stats: StorageStats = {
	workspaces: [
		{
			workspaceId: "w1",
			repoId: "r1",
			repoName: "helmor",
			bytes: 10,
			shared: false,
		},
		{
			workspaceId: "w2",
			repoId: "r2",
			repoName: "site",
			bytes: 25,
			shared: false,
		},
		{
			workspaceId: "w3",
			repoId: "r1",
			repoName: "helmor",
			bytes: 30,
			shared: false,
		},
		{
			workspaceId: "w4",
			repoId: "r2",
			repoName: "site",
			bytes: 25,
			shared: true,
		},
	],
	totalBytes: 65,
	freeBytes: null,
	measuredAtMs: 0,
};

describe("repoShares", () => {
	it("adds up workspaces per project, biggest first, skipping shared folders", () => {
		expect(repoShares(stats)).toEqual([
			{ repoId: "r1", repoName: "helmor", bytes: 40 },
			{ repoId: "r2", repoName: "site", bytes: 25 },
		]);
	});

	it("is empty when nothing was measured", () => {
		expect(repoShares({ ...stats, workspaces: [] })).toEqual([]);
	});
});
