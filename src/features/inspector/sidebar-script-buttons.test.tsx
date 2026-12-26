import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test/render-with-providers";
import { SidebarScriptButtons } from "./sidebar-script-buttons";

const apiMocks = vi.hoisted(() => ({ loadRepoScripts: vi.fn() }));

vi.mock("@/lib/api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/api")>();
	return { ...actual, loadRepoScripts: apiMocks.loadRepoScripts };
});

const scripts = (runActions: { id: string; name: string }[]) => ({
	setupScript: "bun install",
	archiveScript: null,
	setupFromProject: false,
	runFromProject: false,
	archiveFromProject: false,
	autoRunSetup: false,
	runActions: runActions.map((action) => ({
		...action,
		command: "bun run dev",
		mode: "concurrent",
		fromProject: false,
	})),
});

function setup(completedAt: string | null = null) {
	const onRun = vi.fn();
	const onShow = vi.fn();
	renderWithProviders(
		<SidebarScriptButtons
			workspaceId="workspace-1"
			repoId="repo-1"
			activeRunActionId={null}
			setupCompletedAt={completedAt}
			runShortcut={null}
			terminalShortcut={null}
			onRun={onRun}
			onShow={onShow}
		/>,
	);
	return { onRun, onShow, user: userEvent.setup() };
}

describe("SidebarScriptButtons", () => {
	beforeEach(() => {
		apiMocks.loadRepoScripts.mockReset();
	});
	afterEach(cleanup);

	it("Run starts the run action and brings the Run tab forward", async () => {
		apiMocks.loadRepoScripts.mockResolvedValue(
			scripts([{ id: "dev", name: "Dev" }]),
		);
		const { onRun, onShow, user } = setup();
		await waitFor(() => expect(apiMocks.loadRepoScripts).toHaveBeenCalled());
		// Let the resolved scripts reach the component.
		await screen.findByRole("button", { name: /run/i });
		await waitFor(async () => {
			await user.click(screen.getByRole("button", { name: /run/i }));
			expect(onRun).toHaveBeenCalled();
		});

		expect(onShow).toHaveBeenLastCalledWith("run");
	});

	it("with no run action, Run only opens the Run tab so its prompt shows", async () => {
		apiMocks.loadRepoScripts.mockResolvedValue(scripts([]));
		const { onRun, onShow, user } = setup();
		await waitFor(() => expect(apiMocks.loadRepoScripts).toHaveBeenCalled());

		await user.click(screen.getByRole("button", { name: /run/i }));

		expect(onRun).not.toHaveBeenCalled();
		expect(onShow).toHaveBeenCalledWith("run");
	});

	it("shows completed setup as a status icon alongside Run and Terminal", async () => {
		apiMocks.loadRepoScripts.mockResolvedValue(scripts([]));
		const { onRun, onShow, user } = setup("2026-01-01");
		await screen.findByRole("img", { name: "Setup completed" });
		expect(screen.getAllByRole("button")).toHaveLength(2);

		await user.click(screen.getByRole("button", { name: /terminal/i }));

		expect(onShow.mock.calls).toEqual([["terminal"]]);
		expect(onRun).not.toHaveBeenCalled();
	});
});
