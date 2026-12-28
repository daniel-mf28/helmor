/**
 * Live background-task membership for one Claude `query()`.
 *
 * Two signals exist (see `SDKBackgroundTasksChangedMessage` in the SDK's
 * `sdk.d.ts`):
 *
 * - `background_tasks_changed` — a LEVEL signal: the full set of live
 *   background tasks after every membership change. REPLACE semantics.
 *   Entries flagged `ambient` are not activity and must not hold a turn open.
 *   Order against `task_started` is unspecified, and a task may leave the set
 *   with no `task_updated` / `task_notification` at all. Nothing is emitted at
 *   process start, so the set starts empty per query.
 * - `task_started` / `task_updated` / `task_notification` — EDGE bookends.
 *   Older CLIs only send these, so they remain the fallback until the first
 *   level snapshot arrives; after that the level is authoritative and edges
 *   no longer change membership (a late `task_started` must not resurrect a
 *   task the level already dropped, and a missed bookend must not wedge it).
 */

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

export interface PendingBgTask {
	taskId: string;
	runId?: string;
	toolUseId?: string;
	taskType?: string;
	description?: string;
	startedAt: number;
	terminalStatus?: string;
}

export type BackgroundMembershipChange =
	| "none"
	/** A task joined the live set. */
	| "added"
	/** The set changed without gaining anything (removals / no-op snapshot). */
	| "settled";

interface LevelEntry {
	task_id?: unknown;
	run_id?: unknown;
	task_type?: unknown;
	description?: unknown;
	ambient?: unknown;
}

export class BackgroundTaskMembership {
	readonly pending = new Map<string, PendingBgTask>();
	/** True once a `background_tasks_changed` snapshot has been seen. */
	private levelAuthoritative = false;

	get size(): number {
		return this.pending.size;
	}

	/** True for SDK events that are internal bookkeeping and must not reach
	 *  the pipeline (they would render as raw "System: …" text). */
	static isInternalEvent(message: SDKMessage): boolean {
		return (
			message.type === "system" &&
			(message as { subtype?: string }).subtype === "background_tasks_changed"
		);
	}

	/** Apply one SDK message. Non-system messages are ignored. */
	apply(message: SDKMessage): BackgroundMembershipChange {
		if (message.type !== "system") return "none";
		const subtype = (message as { subtype?: string }).subtype;
		if (subtype === "background_tasks_changed") {
			return this.applyLevel(message);
		}
		if (this.levelAuthoritative) return "none";
		return this.applyEdge(subtype, message);
	}

	private applyLevel(message: SDKMessage): BackgroundMembershipChange {
		this.levelAuthoritative = true;
		const raw = (message as { tasks?: unknown }).tasks;
		const entries = Array.isArray(raw) ? (raw as LevelEntry[]) : [];
		const next = new Map<string, PendingBgTask>();
		for (const entry of entries) {
			if (!entry || typeof entry.task_id !== "string") continue;
			if (entry.ambient === true) continue;
			const runId = typeof entry.run_id === "string" ? entry.run_id : undefined;
			const existing = this.pending.get(entry.task_id);
			const prior =
				existing?.runId && runId && existing.runId !== runId
					? undefined
					: existing;
			const task = prior ?? { taskId: entry.task_id, startedAt: Date.now() };
			next.set(
				entry.task_id,
				Object.assign(task, {
					runId: runId ?? prior?.runId,
					taskId: entry.task_id,
					toolUseId: prior?.toolUseId,
					taskType:
						typeof entry.task_type === "string"
							? entry.task_type
							: prior?.taskType,
					description:
						typeof entry.description === "string"
							? entry.description
							: prior?.description,
				}),
			);
		}
		let added = false;
		for (const id of next.keys()) {
			if (!this.pending.has(id)) added = true;
		}
		this.pending.clear();
		for (const [id, task] of next) this.pending.set(id, task);
		return added ? "added" : "settled";
	}

	private applyEdge(
		subtype: string | undefined,
		message: SDKMessage,
	): BackgroundMembershipChange {
		const m = message as {
			task_id?: string;
			tool_use_id?: string;
			task_type?: string;
			description?: string;
			ambient?: boolean;
			skip_transcript?: boolean;
		};
		if (m.task_id) {
			if (subtype === "task_started") {
				// Ambient/housekeeping tasks (watchers, skip_transcript) are not
				// activity — tracking them would stall the turn until the drain
				// timeout.
				if (m.ambient === true || m.skip_transcript === true) return "none";
				this.pending.set(m.task_id, {
					taskId: m.task_id,
					toolUseId: m.tool_use_id,
					taskType: m.task_type,
					description: m.description,
					startedAt: Date.now(),
				});
				return "added";
			}
			if (subtype === "task_notification") {
				this.pending.delete(m.task_id);
				return "settled";
			}
			if (subtype === "task_updated") {
				const pending = this.pending.get(m.task_id);
				const status = terminalTaskUpdateStatus(message);
				if (pending && status) {
					pending.terminalStatus = status;
					this.pending.delete(m.task_id);
				}
				return "settled";
			}
			return "none";
		}
		if (subtype === "task_notification" && m.tool_use_id) {
			for (const [id, pending] of this.pending) {
				if (pending.toolUseId === m.tool_use_id) {
					this.pending.delete(id);
					break;
				}
			}
			return "settled";
		}
		return "none";
	}
}

function terminalTaskUpdateStatus(message: SDKMessage): string | null {
	const status = (message as { patch?: { status?: unknown } }).patch?.status;
	if (typeof status !== "string") return null;
	return isTerminalTaskStatus(status) ? status : null;
}

function isTerminalTaskStatus(status: string): boolean {
	return (
		status === "completed" ||
		status === "failed" ||
		status === "cancelled" ||
		status === "killed" ||
		status === "canceled" ||
		status === "errored"
	);
}
