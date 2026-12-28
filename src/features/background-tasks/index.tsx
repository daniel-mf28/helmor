import { ChevronDown, ChevronUp, Clock3, Square } from "lucide-react";
import { useState } from "react";
import { useSettings } from "@/lib/settings";
import { hour, reveal, type Task, useTaskMonitor } from "./monitor";
import { StopTaskDialog } from "./stop-task-dialog";

function elapsed(ms: number) {
	const mins = Math.floor(ms / 60000);
	return mins < 1
		? "<1m"
		: mins < 60
			? `${mins}m`
			: `${Math.floor(mins / 60)}h ${mins % 60}m`;
}
export function BackgroundTasks() {
	const { tasks, names, now } = useTaskMonitor();
	const { settings } = useSettings();
	const [open, setOpen] = useState(false);

	const [selected, setSelected] = useState<string | null>(null);
	const byWorkspace = new Map<string, Task[]>();
	for (const task of tasks) {
		const id = task.workspaceId ?? task.sessionId;
		const rows = byWorkspace.get(id) ?? [];
		rows.push(task);
		byWorkspace.set(id, rows);
	}
	const warning = settings.backgroundWarningHours ?? 1;

	const old = (task: Task) => now - task.startedAt >= warning * hour;
	const active = tasks.find((t) => t.handle === selected);
	return (
		<section className="shrink-0 border-t border-border/60 px-2 py-1 text-small text-sidebar-foreground">
			<button
				type="button"
				className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-sidebar-accent"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
			>
				<Clock3 className="size-3.5" />
				Background tasks
				<span
					className={`ml-auto rounded px-1.5 text-mini tabular-nums ${tasks.some(old) ? "bg-status-warning/15 text-status-warning" : "bg-sidebar-accent"}`}
				>
					{tasks.length}
				</span>
				{open ? (
					<ChevronDown className="size-3.5" />
				) : (
					<ChevronUp className="size-3.5" />
				)}
			</button>
			{open && (
				<div className="max-h-[32vh] overflow-y-auto px-1 pb-1">
					{[...byWorkspace].map(([id, items]) => (
						<div key={id}>
							<h3 className="truncate px-1 pt-2 font-medium text-mini opacity-70">
								{names.get(id) || id}
							</h3>
							{items.map((task) => (
								<div
									key={task.handle}
									className="flex items-center rounded-md hover:bg-sidebar-accent"
								>
									<button
										type="button"
										disabled={!task.workspaceId}
										title={task.description}
										className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-1 py-1.5 text-left"
										onClick={() => reveal(task)}
									>
										<span
											aria-label={old(task) ? "Long-running" : "Running"}
											className={`size-1.5 shrink-0 rounded-full ${old(task) ? "bg-status-warning" : "bg-status-success"}`}
										/>
										<span className="truncate">{task.description}</span>
										<span className="ml-auto shrink-0 text-mini tabular-nums opacity-70">
											{elapsed(now - task.startedAt)}
										</span>
									</button>
									<button
										type="button"
										aria-label={`Stop ${task.description}`}
										title="Stop task"
										className="cursor-pointer rounded p-1.5 opacity-70 hover:bg-destructive/10 hover:text-destructive hover:opacity-100"
										onClick={() => setSelected(task.handle)}
									>
										<Square className="size-3" fill="currentColor" />
									</button>
								</div>
							))}
						</div>
					))}
					{!tasks.length && (
						<p className="px-1 py-1 text-mini opacity-70">
							No active Claude tasks
						</p>
					)}
				</div>
			)}
			{active && (
				<StopTaskDialog
					key={active.handle}
					task={active}
					close={() => setSelected(null)}
				/>
			)}
		</section>
	);
}
