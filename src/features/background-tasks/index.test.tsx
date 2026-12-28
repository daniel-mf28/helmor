import { QueryClient } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { buildSessionRunStates } from "@/lib/session-run-state";
import { SessionRunStatesProvider } from "@/lib/session-run-state-context";
import { WorkspaceToastProvider } from "@/lib/workspace-toast-context";
import { publishShellEvent } from "@/shell/event-bus";
import { renderWithProviders } from "@/test/render-with-providers";
import { BackgroundTasks } from "./index";
import { TaskMonitor } from "./monitor";

const { control, notify, toast } = vi.hoisted(() => ({
	control: vi.fn(),
	notify: vi.fn(),
	toast: vi.fn(),
}));
vi.mock("@/lib/api", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/api")>()),
	stopBackgroundTask: control,
}));
vi.mock("@/lib/use-os-notifications", () => ({
	useOsNotifications: () => notify,
}));
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});
function view() {
	const states = buildSessionRunStates(
		["a", "b"].map((id) => ({
			sessionId: id,
			provider: "claude",
			workspaceId: "Fabric",
			backgroundTasks: [
				{
					taskId: "id",
					taskType: "local_bash",
					handle: id,
					description: `Poll ${id}`,
					startedAt: Date.now() - (id === "a" ? 5 : 0) * 3600000,
				},
			],
		})),
		null,
	);
	return (
		<WorkspaceToastProvider value={toast}>
			<SessionRunStatesProvider value={states}>
				<TaskMonitor>
					<BackgroundTasks />
				</TaskMonitor>
			</SessionRunStatesProvider>
		</WorkspaceToastProvider>
	);
}
it("groups by workspace, navigates to the owner, and confirms stopping only the selected run", async () => {
	control.mockResolvedValue(undefined);
	renderWithProviders(view(), { queryClient: new QueryClient() });
	fireEvent.click(screen.getByRole("button", { name: /Background tasks/ }));
	expect(screen.getAllByText("Fabric")).toHaveLength(1);
	const reveal = vi.fn();
	window.addEventListener("helmor:reveal-task-session", reveal, { once: true });
	fireEvent.click(screen.getByText("Poll a"));
	expect(reveal.mock.calls[0]?.[0].detail).toEqual({
		workspaceId: "Fabric",
		sessionId: "a",
	});
	expect(screen.queryByLabelText("Task alerts")).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Stop Poll b" }));
	expect(control).not.toHaveBeenCalled();
	fireEvent.click(screen.getByText("Stop task"));
	await waitFor(() => expect(control).toHaveBeenCalledWith("b", "b"));
});
it("alerts once for a long task and immediately for interrupted work", () => {
	const { rerender } = renderWithProviders(view(), {
		queryClient: new QueryClient(),
	});
	rerender(view());
	expect(notify).toHaveBeenCalledTimes(1);
	publishShellEvent({
		type: "backgroundTasksInterrupted",
		workspaceId: "Fabric",
		sessionId: "a",
		count: 2,
	});
	expect(notify).toHaveBeenCalledTimes(2);
	expect(toast).toHaveBeenLastCalledWith(
		expect.stringContaining("2 pending tasks"),
		expect.any(String),
		"destructive",
		expect.objectContaining({ persistent: true }),
	);
});
