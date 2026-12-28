import { randomUUID } from "node:crypto";
import type { Query } from "@anthropic-ai/claude-agent-sdk";
import type {
	BackgroundTaskMembership,
	PendingBgTask,
} from "./background-membership.js";

// A UI handle identifies one run, even when a resumed CLI reuses its task id.
export class BackgroundTaskTracker {
	private handles = new WeakMap<PendingBgTask, string>();
	private previous = "[]";
	constructor(
		private membership: BackgroundTaskMembership,
		private query: Pick<Query, "stopTask">,
		private publish: (tasks: object[]) => void,
	) {}
	sync() {
		const tasks = Array.from(this.membership.pending.values(), (task) => {
			let handle = this.handles.get(task);
			if (!handle) {
				handle = randomUUID();
				this.handles.set(task, handle);
			}
			return {
				handle,
				taskId: task.taskId,
				taskType: task.taskType ?? "task",
				description: task.description?.slice(0, 512) || task.taskId,
				startedAt: task.startedAt,
			};
		});
		const next = JSON.stringify(tasks);
		if (next !== this.previous) {
			this.previous = next;
			this.publish(tasks);
		}
	}
	async stop(handle: string) {
		const task = Array.from(this.membership.pending.values()).find(
			(t) => this.handles.get(t) === handle,
		);
		if (!task) throw new Error("This background task is no longer running.");
		await this.query.stopTask(task.taskId);
	}
}
