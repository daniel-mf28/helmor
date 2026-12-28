import { useMutation } from "@tanstack/react-query";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { stopBackgroundTask } from "@/lib/api";
import { extractError } from "@/lib/errors";
import type { Task } from "./monitor";

export function StopTaskDialog({
	task,
	close,
}: {
	task: Task;
	close: () => void;
}) {
	const stop = useMutation({
		mutationFn: () => stopBackgroundTask(task.sessionId, task.handle),
		onSuccess: close,
	});
	return (
		<ConfirmDialog
			open
			title="Stop background task?"
			confirmLabel="Stop task"
			description={
				<>
					<span className="mb-2 block break-words font-medium text-foreground">
						{task.description}
					</span>
					External jobs started by this task may keep running and billing.
					{stop.error && (
						<span role="alert" className="mt-2 block text-status-danger">
							{extractError(stop.error, "Unable to stop task").message}
						</span>
					)}
				</>
			}
			loading={stop.isPending}
			onOpenChange={(open) => {
				if (!open) close();
			}}
			onConfirm={() => stop.mutate()}
		/>
	);
}
