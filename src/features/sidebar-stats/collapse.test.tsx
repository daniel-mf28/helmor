import { QueryClient } from "@tanstack/react-query";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { BackgroundTasks } from "@/features/background-tasks";
import { TaskMonitor } from "@/features/background-tasks/monitor";
import { helmorQueryKeys } from "@/lib/query-client";
import { buildSessionRunStates } from "@/lib/session-run-state";
import { SessionRunStatesProvider } from "@/lib/session-run-state-context";
import { renderWithProviders } from "@/test/render-with-providers";
import { type PlanRow, PlanRows } from "./plan-limits";
import { StorageSection } from "./storage";

afterEach(() => {
	cleanup();
	localStorage.removeItem("helmor.sidebar.storage.collapsed");
	localStorage.removeItem("helmor.sidebar.plans.collapsed");
});
it("keeps the storage total and split bar, and remembers each section independently", () => {
	const queryClient = new QueryClient();
	queryClient.setQueryData(helmorQueryKeys.storageStats, {
		totalBytes: 1024 ** 3,
		freeBytes: null,
		measuredAtMs: 1,
		workspaces: [
			{
				workspaceId: "one",
				repoId: "a",
				repoName: "Fabric",
				bytes: 1024 ** 3,
				shared: false,
			},
		],
	});
	const rows: PlanRow[] = [80, 15].map((leftPercent) => ({
		id: String(leftPercent),
		provider: leftPercent === 15 ? "codex" : "claude",
		label: leftPercent === 15 ? "GPT" : "Personal",
		window: {
			leftPercent,
			usedPercent: 100 - leftPercent,
			label: "5h",
			resetsAt: 3600,
			expired: false,
		},
	}));
	const sidebar = (running = false) => {
		const states = buildSessionRunStates(
			running
				? [
						{
							sessionId: "owner",
							workspaceId: "one",
							provider: "claude",
							backgroundTasks: [
								{
									taskId: "alarm",
									taskType: "local_bash",
									handle: "run",
									description: "Waiting",
									startedAt: Date.now(),
								},
							],
						},
					]
				: [],
			null,
		);
		return (
			<SessionRunStatesProvider value={states}>
				<TaskMonitor>
					<PlanRows rows={rows} now={0} />
					<StorageSection selectedWorkspaceId="one" />
					<BackgroundTasks />
				</TaskMonitor>
			</SessionRunStatesProvider>
		);
	};
	const mount = () => renderWithProviders(sidebar(), { queryClient });
	const view = mount();
	fireEvent.click(screen.getByRole("button", { name: "Storage" }));
	expect(screen.queryByText("Fabric")).toBeNull();
	expect(screen.getByTitle("Fabric · 1.0 GB")).toBeTruthy();
	expect(screen.getByText("1.0 GB")).toBeTruthy();
	expect(screen.getByText("Personal")).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "Plan limits" }));
	expect(screen.queryByText("GPT")).toBeNull();
	expect(screen.queryByText("left")).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: /Background tasks/ }));
	view.rerender(sidebar(true));
	expect(screen.getByText("Waiting")).toBeTruthy();
	expect(
		screen
			.getByRole("button", { name: "Plan limits" })
			.getAttribute("aria-expanded"),
	).toBe("false");
	expect(screen.queryByText("GPT")).toBeNull();
	view.unmount();
	mount();
	expect(screen.queryByText("Personal")).toBeNull();
	expect(screen.queryByText("GPT")).toBeNull();
	expect(screen.queryByText("15%")).toBeNull();
	expect(screen.queryByText("1h")).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Storage" }));
	expect(screen.getByText("Fabric")).toBeTruthy();
	expect(screen.queryByText("Personal")).toBeNull();
});
