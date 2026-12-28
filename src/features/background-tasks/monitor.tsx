import { useQuery } from "@tanstack/react-query";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useMemo,
	useRef,
} from "react";
import { useNow } from "@/features/sidebar-stats/hooks/use-now";
import type { BackgroundTaskSummary } from "@/lib/api";
import { workspaceGroupsQueryOptions } from "@/lib/query-client";
import { useSessionRunStates } from "@/lib/session-run-state-context";
import { useSettings } from "@/lib/settings";
import { useOsNotifications } from "@/lib/use-os-notifications";
import { useWorkspaceToast } from "@/lib/workspace-toast-context";
import { publishShellEvent, useShellEvent } from "@/shell/event-bus";
export type Task = BackgroundTaskSummary & {
	sessionId: string;
	workspaceId: string | null;
};
export const hour = 3600000;
export function reveal(task: {
	workspaceId: string | null;
	sessionId: string;
}) {
	if (task.workspaceId)
		publishShellEvent({
			type: "reveal-task-session",
			workspaceId: task.workspaceId,
			sessionId: task.sessionId,
		});
}

const MonitorContext = createContext<{
	tasks: Task[];
	names: Map<string, string | undefined>;
	now: number;
}>({ tasks: [], names: new Map(), now: 0 });
export const useTaskMonitor = () => useContext(MonitorContext);

// The sidebar unmounts in editor mode. Keep alerts alive across view changes.
export function TaskMonitor({ children }: { children: ReactNode }) {
	const sessions = useSessionRunStates();
	const { settings } = useSettings();
	const notify = useOsNotifications(settings);
	const toast = useWorkspaceToast();
	const now = useNow(30_000);
	const alerted = useRef(new Set<string>());
	const tasks = useMemo(
		() =>
			Array.from(sessions.values())
				.flatMap((s) =>
					(s.backgroundTasks ?? []).map((task) => ({
						...task,
						sessionId: s.sessionId,
						workspaceId: s.workspaceId,
					})),
				)
				.sort((a, b) => a.startedAt - b.startedAt),
		[sessions],
	);
	const { data: groups } = useQuery({
		...workspaceGroupsQueryOptions(),
		enabled: false,
	});
	const names = useMemo(
		() =>
			new Map(
				groups.flatMap((group) =>
					group.rows.map(
						(row) =>
							[
								row.id,
								row.customName || row.title || row.directoryName,
							] as const,
					),
				),
			),
		[groups],
	);
	const alert = settings.backgroundAlertHours ?? 4;
	useEffect(() => {
		const live = new Set(tasks.map((t) => t.handle));
		for (const id of alerted.current)
			if (!live.has(id)) alerted.current.delete(id);
		const overdue = tasks.filter(
			(t) =>
				now - t.startedAt >= alert * hour && !alerted.current.has(t.handle),
		);
		const first = overdue[0];
		if (!first) return;
		for (const task of overdue) alerted.current.add(task.handle);
		const title = "Long-running Claude tasks";
		const body = `${overdue.length} background ${overdue.length === 1 ? "task has" : "tasks have"} been running for at least ${alert}h.`;
		notify({ title, body });
		toast(body, title, "default", {
			action: first.workspaceId
				? { label: "Open session", onClick: () => reveal(first) }
				: undefined,
		});
	}, [now, tasks, alert, notify, toast]);
	useShellEvent("backgroundTasksInterrupted", (event) => {
		const title = "Claude background work interrupted";
		const body = `${(event.workspaceId && names.get(event.workspaceId)) || "A session"} ended with ${event.count} pending ${event.count === 1 ? "task" : "tasks"}. Check external jobs and billing.`;
		notify({ title, body });
		toast(body, title, "destructive", {
			persistent: true,
			action: event.workspaceId
				? { label: "Open session", onClick: () => reveal(event) }
				: undefined,
		});
	});

	const value = useMemo(() => ({ tasks, names, now }), [tasks, names, now]);
	return (
		<MonitorContext.Provider value={value}>{children}</MonitorContext.Provider>
	);
}
