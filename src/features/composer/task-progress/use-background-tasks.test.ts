import { describe, expect, it } from "vitest";
import type { TaskState, ToolCallPart } from "@/lib/api";
import {
	type BackgroundTask,
	mergeBackgroundTasks,
} from "./use-background-tasks";

function state(id: string, status: TaskState["status"]): TaskState {
	return { id, status, description: id };
}

function historical(id: string, status: TaskState["status"]): BackgroundTask {
	return {
		state: state(id, status),
		tool: { type: "tool-call", toolCallId: `tool-${id}` } as ToolCallPart,
	};
}

describe("mergeBackgroundTasks", () => {
	it("drops stale historical running/pending/paused tasks on an idle chat", () => {
		const merged = mergeBackgroundTasks(
			[
				historical("a", "running"),
				historical("b", "pending"),
				historical("c", "paused"),
				historical("d", "completed"),
				historical("e", "failed"),
			],
			[],
		);
		expect(merged.map((t) => [t.state.id, t.state.status])).toEqual([
			["d", "completed"],
			["e", "failed"],
		]);
	});

	it("returns nothing when every historical task is stale (fallbacks can show)", () => {
		expect(mergeBackgroundTasks([historical("a", "running")], [])).toEqual([]);
	});

	it("keeps live tasks, grafting the historical tool part", () => {
		const hist = historical("a", "running");
		const merged = mergeBackgroundTasks([hist], [state("a", "running")]);
		expect(merged).toHaveLength(1);
		expect(merged[0].tool).toBe(hist.tool);
		expect(merged[0].state.status).toBe("running");
	});

	it("drops historical running tasks the live snapshot no longer reports", () => {
		const merged = mergeBackgroundTasks(
			[historical("old", "running"), historical("done", "completed")],
			[state("new", "running")],
		);
		expect(merged.map((t) => t.state.id)).toEqual(["done", "new"]);
		expect(merged[1].tool).toBeNull();
	});

	it("lets a live terminal status override a historical running one", () => {
		const merged = mergeBackgroundTasks(
			[historical("a", "running")],
			[state("a", "completed")],
		);
		expect(merged[0].state.status).toBe("completed");
	});
});
