import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useStreamingStore } from "@/features/conversation/state/streaming-store";
import {
	getTerminalDisplayTitle,
	getTerminals,
	subscribeToWorkspaceList,
} from "@/features/inspector/terminal-store";
import {
	getTerminalSessionsForWorkspace,
	subscribeToWorkspaceTerminalSessions,
} from "@/features/terminal/terminal-session-store";
import type {
	ExtendedMessagePart,
	TaskState,
	ThreadMessageLike,
	ToolCallPart,
} from "@/lib/api";
import { sessionThreadMessagesQueryOptions } from "@/lib/query-client";

const EMPTY_TASKS: readonly TaskState[] = Object.freeze([]);

export type BackgroundFallbackItem = {
	id: string;
	kind: "inspector-terminal" | "terminal-session";
	title: string;
	typeKey: string;
	command?: string | null;
	status: "running";
};

/** A task plus the tool call it rides on — the tool carries the command /
 *  prompt (`args`) and the raw output (`result`) that TaskState lacks. Live
 *  streaming snapshots have no tool part, so `tool` is nullable. */
export type BackgroundTask = {
	state: TaskState;
	tool: ToolCallPart | null;
};

export type BackgroundTasksData =
	| { mode: "hidden"; tasks: readonly BackgroundTask[]; fallbacks: readonly [] }
	| { mode: "tasks"; tasks: readonly BackgroundTask[]; fallbacks: readonly [] }
	| {
			mode: "fallbacks";
			tasks: readonly [];
			fallbacks: readonly BackgroundFallbackItem[];
	  };

function collectToolTaskState(
	part: ToolCallPart,
	tasksById: Map<string, BackgroundTask>,
) {
	if (part.taskState) {
		tasksById.set(part.taskState.id, { state: part.taskState, tool: part });
	}
	for (const child of part.children ?? []) {
		collectTaskStateFromPart(child, tasksById);
	}
}

function collectTaskStateFromPart(
	part: ExtendedMessagePart,
	tasksById: Map<string, BackgroundTask>,
) {
	if (part.type === "tool-call") {
		collectToolTaskState(part, tasksById);
		return;
	}
	if (part.type === "collapsed-group") {
		for (const tool of part.tools) collectToolTaskState(tool, tasksById);
	}
}

export function extractTaskStatesFromMessages(
	messages: readonly ThreadMessageLike[],
): BackgroundTask[] {
	const tasksById = new Map<string, BackgroundTask>();
	for (const message of messages) {
		for (const part of message.content) {
			collectTaskStateFromPart(part, tasksById);
		}
	}
	return Array.from(tasksById.values());
}

const LIVE_ONLY_STATUSES: ReadonlySet<TaskState["status"]> = new Set([
	"pending",
	"running",
	"paused",
]);

/**
 * Merge historical task states (re-derived from the persisted thread) with
 * the live streaming snapshot. The live snapshot is the only authority on
 * whether a task is still in flight: it is replaced on every
 * `taskStateUpdate` and cleared when the turn ends. A historical
 * pending/running/paused state that the live snapshot does not vouch for is
 * therefore a stale mid-turn snapshot (e.g. an idle chat still showing
 * "49/59 Running") and is dropped. Terminal history (completed / failed /
 * cancelled / killed) is always kept, and live states win over — while
 * grafting onto — their historical tool part (command / prompt / output).
 */
export function mergeBackgroundTasks(
	historicalTasks: readonly BackgroundTask[],
	activeTasks: readonly TaskState[],
): BackgroundTask[] {
	const liveIds = new Set(activeTasks.map((state) => state.id));
	const byId = new Map<string, BackgroundTask>();
	for (const task of historicalTasks) {
		if (
			LIVE_ONLY_STATUSES.has(task.state.status) &&
			!liveIds.has(task.state.id)
		) {
			continue;
		}
		byId.set(task.state.id, task);
	}
	for (const state of activeTasks) {
		const tool =
			historicalTasks.find((task) => task.state.id === state.id)?.tool ?? null;
		byId.set(state.id, { state, tool });
	}
	return Array.from(byId.values());
}

function useInspectorTerminalFallbacks(
	workspaceId: string | null | undefined,
	enabled: boolean,
): BackgroundFallbackItem[] {
	const read = useMemo(
		() => () => {
			if (!enabled || !workspaceId) return [];
			const terminals = getTerminals(workspaceId);
			return terminals
				.map((terminal, index) => ({
					terminal,
					index,
					total: terminals.length,
				}))
				.filter(({ terminal }) => terminal.status === "running")
				.map(({ terminal, index, total }) => ({
					id: `${workspaceId}:terminal:${terminal.id}`,
					kind: "inspector-terminal" as const,
					title: getTerminalDisplayTitle(index, total),
					typeKey: "taskPanelTypeTerminal",
					status: "running" as const,
				}));
		},
		[enabled, workspaceId],
	);
	const [items, setItems] = useState<BackgroundFallbackItem[]>(read);

	useEffect(() => {
		if (!enabled || !workspaceId) {
			setItems([]);
			return;
		}
		const refresh = () => setItems(read());
		return subscribeToWorkspaceList(workspaceId, refresh);
	}, [enabled, read, workspaceId]);

	return items;
}

function useTerminalSessionFallbacks(
	workspaceId: string | null | undefined,
	enabled: boolean,
): BackgroundFallbackItem[] {
	const read = useMemo(
		() => () => {
			if (!enabled || !workspaceId) return [];
			return getTerminalSessionsForWorkspace(workspaceId)
				.filter((session) => session.status === "running")
				.map((session) => ({
					id: `${workspaceId}:terminal-session:${session.sessionId}`,
					kind: "terminal-session" as const,
					title: session.agentKind ?? "terminalMode",
					typeKey: "taskPanelTypeTerminal",
					command: session.bootCommand,
					status: "running" as const,
				}));
		},
		[enabled, workspaceId],
	);
	const [items, setItems] = useState<BackgroundFallbackItem[]>(read);

	useEffect(() => {
		if (!enabled || !workspaceId) {
			setItems([]);
			return;
		}
		const refresh = () => setItems(read());
		return subscribeToWorkspaceTerminalSessions(workspaceId, refresh);
	}, [enabled, read, workspaceId]);

	return items;
}

/**
 * Session background-task feed for the composer task panel. Live tasks come
 * from the streaming store during a turn; historical terminal states are
 * re-derived from the rendered thread cache (same source the conversation
 * reads). When the session has no tasks at all, running workspace processes
 * (terminals) surface as fallback items.
 */
export function useBackgroundTasks({
	sessionId,
	workspaceId,
}: {
	sessionId: string | null;
	workspaceId?: string | null;
}): BackgroundTasksData {
	const activeTasks = useStreamingStore((state) =>
		sessionId
			? (state.activeTasksBySession[sessionId] ?? EMPTY_TASKS)
			: EMPTY_TASKS,
	);
	const { data: messages } = useQuery({
		...sessionThreadMessagesQueryOptions(sessionId ?? ""),
		enabled: !!sessionId,
	});
	const historicalTasks = useMemo(
		() => extractTaskStatesFromMessages(messages ?? []),
		[messages],
	);
	const tasks = useMemo(
		() => mergeBackgroundTasks(historicalTasks, activeTasks),
		[activeTasks, historicalTasks],
	);
	const fallbackEnabled = tasks.length === 0;
	const inspectorTerminalFallbacks = useInspectorTerminalFallbacks(
		workspaceId,
		fallbackEnabled,
	);
	const terminalSessionFallbacks = useTerminalSessionFallbacks(
		workspaceId,
		fallbackEnabled,
	);

	return useMemo(() => {
		if (tasks.length > 0) {
			return { mode: "tasks", tasks, fallbacks: [] };
		}
		const fallbacks = [
			...inspectorTerminalFallbacks,
			...terminalSessionFallbacks,
		];
		if (fallbacks.length > 0) {
			return { mode: "fallbacks", tasks: [], fallbacks };
		}
		return { mode: "hidden", tasks: [], fallbacks: [] };
	}, [inspectorTerminalFallbacks, tasks, terminalSessionFallbacks]);
}
