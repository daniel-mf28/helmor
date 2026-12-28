import { expect, test } from "bun:test";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { BackgroundTaskMembership } from "./background-membership.js";
import { BackgroundTaskTracker } from "./background-task-tracker.js";

test("a stale tracker cannot stop a replacement or sibling task", async () => {
	const membership = new BackgroundTaskMembership();
	const stopped: string[] = [];
	const snapshots: { handle: string; taskId: string }[][] = [];
	const tracker = new BackgroundTaskTracker(
		membership,
		{
			stopTask: async (id) => {
				stopped.push(id);
			},
		},
		(tasks) => snapshots.push(tasks as { handle: string; taskId: string }[]),
	);
	function update(run: string) {
		membership.apply({
			type: "system",
			subtype: "background_tasks_changed",
			tasks: [{ task_id: "timer", run_id: run }, { task_id: "sibling" }],
		} as unknown as SDKMessage);
		tracker.sync();
	}
	update("1");
	update("1");
	expect(snapshots).toHaveLength(1);
	const original = snapshots[0]![0]!.handle;
	update("2");
	expect(snapshots[1]![1]!.handle).toBe(snapshots[0]![1]!.handle);
	await expect(tracker.stop(original)).rejects.toThrow("no longer running");
	await tracker.stop(snapshots[1]![0]!.handle);
	expect(stopped).toEqual(["timer"]);
});
