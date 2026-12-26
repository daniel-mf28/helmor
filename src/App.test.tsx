import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { WorkspacesSidebar } from "./features/navigation";
import { WorkspacePanel } from "./features/panel";
import type { WorkspaceGroup } from "./lib/api";
import { renderWithProviders } from "./test/render-with-providers";

vi.mock("./App.css", () => ({}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
	open: vi.fn(),
}));

const SIDEBAR_WIDTH_STORAGE_KEY = "helmor.workspaceSidebarWidth";

// `use-panels.ts` writes inline `style.width` directly on the pane element
// (not as a CSS custom property) so the per-frame drag work doesn't trigger a
// WebKit subtree-wide style invalidation. The test reads back the same inline
// width to confirm React state → inline-style sync via `useLayoutEffect`.
function getPaneInlineWidth(target: "sidebar"): string {
	return getPaneElement(target)?.style.width ?? "";
}

function getPaneElement(target: "sidebar"): HTMLElement | null {
	const pane = document.querySelector(
		`[data-shell-pane="${target}"]`,
	) as HTMLElement | null;
	return pane;
}

describe("App", () => {
	beforeEach(() => {
		window.localStorage.clear();
	});

	afterEach(() => {
		cleanup();
	});

	it("renders the sidebar shell with tooltips, avatars, archive actions, and collapsible groups", async () => {
		const { container } = render(<App />);

		// App boots with githubIdentityState = "checking" and flips to
		// "connected" on the next microtask via the mocked invoke. Wait for
		// the real shell before running sync queries.
		const shell = await screen.findByRole("main", {
			name: "Application shell",
		});
		const sidebar = screen.getByLabelText("Workspace sidebar");
		// Conversation mode has no right column: scripts + terminals live in a
		// bottom drawer that starts closed.
		const scriptsDrawer = screen.getByLabelText("Scripts and terminal");
		const panel = screen.getByLabelText("Workspace panel");
		const dragRegion = screen.getByLabelText("Workspace panel drag region");
		const viewport = screen.getByLabelText("Workspace viewport");
		const composer = screen.getByLabelText("Workspace composer");
		const input = screen.getByLabelText("Workspace input");
		const resizeHandle = screen.getByRole("separator", {
			name: "Resize sidebar",
		});
		const doneGroup = screen.getByRole("button", { name: "Done" });
		const progressGroup = screen.getByRole("button", {
			name: /^In progress/,
		});
		const addRepositoryButton = screen.getByRole("button", {
			name: "Add repository",
		});
		const newWorkspaceButton = screen.getByRole("button", {
			name: "New workspace",
		});
		const safeAreas = container.querySelectorAll(
			'[data-slot="window-safe-top"]',
		);
		const groupsScrollRegion = container.querySelector(
			'[data-slot="workspace-groups-scroll"]',
		);

		expect(shell).toHaveClass("bg-background");
		expect(shell).toHaveClass("h-dvh");
		expect(shell).toHaveClass("overflow-hidden");
		expect(sidebar).toHaveClass("bg-sidebar");
		expect(sidebar).toHaveClass("overflow-hidden");
		expect(scriptsDrawer).toHaveClass("bg-inspector");
		expect(scriptsDrawer).toHaveClass("overflow-hidden");
		expect(scriptsDrawer).toHaveAttribute("data-open", "false");
		expect(scriptsDrawer).toHaveStyle({ height: "0px" });
		// Width driven by CSS var — assert on the documentElement var, not inline style.
		expect(getPaneInlineWidth("sidebar")).toBe("336px");
		expect(
			screen.queryByLabelText("Inspector sidebar"),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("separator", { name: "Resize inspector sidebar" }),
		).not.toBeInTheDocument();
		// The git changes list and actions are gone from the chat view.
		expect(
			screen.queryByLabelText("Inspector section Git"),
		).not.toBeInTheDocument();
		expect(
			screen.queryByLabelText("Inspector section Actions"),
		).not.toBeInTheDocument();
		expect(screen.getByLabelText("Inspector section Tabs")).toBeInTheDocument();
		// Closed drawer: the tabs stay mounted (shortcuts keep working) but
		// hidden, and the body only mounts when opened.
		expect(
			screen.queryByLabelText("Inspector tabs body"),
		).not.toBeInTheDocument();
		expect(
			screen.getByRole("tab", { name: "Setup", hidden: true }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("tab", { name: "Run", hidden: true }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("tab", { name: "Terminal", hidden: true }),
		).toBeInTheDocument();
		expect(panel).toHaveClass("relative");
		expect(panel).toHaveClass("bg-background");
		expect(dragRegion).toHaveAttribute("data-tauri-drag-region");
		expect(viewport).toHaveClass("bg-background");
		expect(composer).toBeInTheDocument();
		expect(input).toHaveAttribute("aria-multiline", "true");
		expect(
			screen.getByText("Ask to make changes, @mention files, run /commands"),
		).toBeInTheDocument();
		expect(resizeHandle).toHaveAttribute("aria-valuenow", "336");
		// Position is written as inline `right` directly on the handle
		// (`useShellPanels.writePaneSize` keeps a `width - hitArea` offset).
		expect(safeAreas).toHaveLength(1);
		expect(safeAreas[0]).toHaveClass("max-[960px]:hidden");
		expect(groupsScrollRegion).toHaveClass("overflow-y-auto");
		expect(groupsScrollRegion).toHaveClass("flex-1");
		expect(screen.getByText("Workspaces")).toBeInTheDocument();
		expect(doneGroup).toBeInTheDocument();
		expect(progressGroup).toBeInTheDocument();

		expect(addRepositoryButton).toBeInTheDocument();
		expect(newWorkspaceButton).toBeInTheDocument();
	});

	it("opens and closes the scripts drawer from the tabs collapse control", async () => {
		const user = userEvent.setup();
		render(<App />);
		await screen.findByRole("main", { name: "Application shell" });
		const drawer = screen.getByLabelText("Scripts and terminal");
		// No workspace is selected in this shell, so the header's panel button
		// isn't rendered; the tabs' own collapse control drives the same state.
		const toggle = screen.getByLabelText("Toggle inspector tabs section");

		expect(drawer).toHaveAttribute("data-open", "false");
		expect(
			screen.queryByLabelText("Inspector tabs body"),
		).not.toBeInTheDocument();

		await user.click(toggle);

		expect(drawer).toHaveAttribute("data-open", "true");
		expect(drawer).not.toHaveStyle({ height: "0px" });
		expect(screen.getByLabelText("Inspector tabs body")).toBeInTheDocument();
		// The tabs fill the drawer rather than sizing themselves.
		const tabsWrapper = screen.getByLabelText("Inspector section Tabs")
			.parentElement?.parentElement;
		expect(tabsWrapper).toHaveStyle({ height: "100%" });

		await user.click(toggle);

		expect(drawer).toHaveAttribute("data-open", "false");
		expect(
			screen.queryByLabelText("Inspector tabs body"),
		).not.toBeInTheDocument();
	});

	it("resizes the sidebar and persists the width", async () => {
		render(<App />);
		await screen.findByRole("main", { name: "Application shell" });

		const resizeHandle = screen.getByRole("separator", {
			name: "Resize sidebar",
		});

		// `useShellPanels` drives drag via pointer events + `setPointerCapture`
		// — so subsequent pointermove/pointerup must target the capture node
		// (the separator), not `window`.
		fireEvent.pointerDown(resizeHandle, {
			pointerId: 1,
			button: 0,
			clientX: 336,
		});

		await waitFor(() => {
			expect(document.body.style.cursor).toBe("ew-resize");
		});

		fireEvent.pointerMove(resizeHandle, { pointerId: 1, clientX: 360 });

		// During drag, width is driven via inline `style.width` on the pane;
		// aria-valuenow only syncs on pointerup (the separator doesn't re-render
		// mid-drag).
		await waitFor(() => {
			expect(getPaneInlineWidth("sidebar")).toBe("360px");
		});

		fireEvent.pointerUp(resizeHandle, { pointerId: 1 });

		await waitFor(() => {
			expect(document.body.style.cursor).toBe("");
			expect(resizeHandle).toHaveAttribute("aria-valuenow", "360");
		});

		expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe("360");
	});

	it("hides the mini-window resize entry from shell chrome", async () => {
		render(<App />);
		await screen.findByRole("main", { name: "Application shell" });

		expect(
			screen.queryByRole("button", { name: "Resize window" }),
		).not.toBeInTheDocument();
	});

	it("uses responsive floating sidebars instead of mini-mode layout state", async () => {
		render(<App />);
		await screen.findByRole("main", { name: "Application shell" });
		const sidebar = getPaneElement("sidebar");
		const sidebarInner = document.querySelector(
			'[data-shell-pane-inner="sidebar"]',
		);
		const sidebarHover = document.querySelector(
			'[data-shell-pane-hover="sidebar"]',
		);

		expect(sidebar).toHaveClass(
			"max-[960px]:absolute",
			"max-[960px]:top-9",
			"max-[960px]:bottom-[18px]",
			"max-[960px]:h-auto",
			"max-[960px]:left-0",
			"max-[960px]:!w-6",
			"max-[960px]:rounded-xl",
			"max-[960px]:overflow-visible",
		);
		expect(sidebarHover).toHaveClass(
			"max-[960px]:absolute",
			"max-[960px]:left-0",
			"max-[960px]:!w-6",
			"max-[960px]:overflow-visible",
			"max-[960px]:pointer-events-auto",
		);
		expect(
			screen.getByRole("button", { name: "Collapse left sidebar" }),
		).toHaveClass("max-[960px]:hidden");
		expect(
			screen.getByRole("separator", { name: "Resize sidebar" }),
		).toHaveClass("max-[960px]:hidden");

		expect(sidebarInner).toHaveClass(
			"max-[960px]:ml-3",
			"max-[960px]:!w-[320px]",
			"max-[960px]:-translate-x-full",
			"max-[960px]:will-change-transform",
			"max-[960px]:opacity-0",
		);
		expect(
			document.querySelector('[data-mini-sidebar-reveal="left"]'),
		).not.toBeInTheDocument();
		expect(
			document.querySelector('[data-mini-sidebar-reveal="right"]'),
		).not.toBeInTheDocument();
		expect(sidebar).toHaveClass("max-[960px]:absolute");
		expect(screen.getByLabelText("Workspace panel")).toHaveClass("flex-1");
	});

	it("restores the saved sidebar width from localStorage", async () => {
		window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "404");

		render(<App />);
		await screen.findByRole("main", { name: "Application shell" });

		// Width is exposed via the CSS var; the React state sync writes it immediately after mount.
		await waitFor(() => {
			expect(getPaneInlineWidth("sidebar")).toBe("404px");
		});
		expect(
			screen.getByRole("separator", { name: "Resize sidebar" }),
		).toHaveAttribute("aria-valuenow", "404");
	});

	it("falls back to repo-name initials when a workspace has no icon", () => {
		const groups: WorkspaceGroup[] = [
			{
				id: "progress",
				label: "In progress",
				tone: "progress",
				rows: [
					{
						id: "repo-avatar",
						title: "Investigate repo avatar fallback",
						repoName: "helmor-core",
					},
				],
			},
		];

		renderWithProviders(
			<WorkspacesSidebar groups={groups} archivedRows={[]} />,
		);

		const workspaceRow = screen.getByRole("button", {
			name: "Investigate repo avatar fallback",
		});
		const workspaceAvatar = workspaceRow.querySelector(
			'[data-slot="workspace-avatar"]',
		);
		expect(workspaceAvatar).toHaveAttribute("data-fallback", "HC");
	});

	it("calls restore for archived workspaces and shows restore errors", async () => {
		const user = userEvent.setup();
		const onRestoreWorkspace = vi.fn();

		renderWithProviders(
			<WorkspacesSidebar
				groups={[]}
				archivedRows={[
					{
						id: "archived-workspace",
						title: "Archived workspace",
						state: "archived",
						repoName: "helmor-core",
					},
				]}
				onRestoreWorkspace={onRestoreWorkspace}
			/>,
		);

		await user.click(screen.getByRole("button", { name: /^Archived/ }));
		await user.click(screen.getByRole("button", { name: "Restore workspace" }));

		expect(onRestoreWorkspace).toHaveBeenCalledWith("archived-workspace");
	});

	it("calls archive for ready workspaces", async () => {
		const user = userEvent.setup();
		const onArchiveWorkspace = vi.fn();

		renderWithProviders(
			<WorkspacesSidebar
				groups={[
					{
						id: "progress",
						label: "In progress",
						tone: "progress",
						rows: [
							{
								id: "ready-workspace",
								title: "Ready workspace",
								state: "ready",
								repoName: "helmor-core",
							},
						],
					},
				]}
				archivedRows={[]}
				onArchiveWorkspace={onArchiveWorkspace}
			/>,
		);

		await user.click(screen.getByRole("button", { name: "Archive workspace" }));
		expect(onArchiveWorkspace).not.toHaveBeenCalled();

		await user.click(
			screen.getByRole("button", { name: "Confirm archive workspace" }),
		);

		expect(onArchiveWorkspace).toHaveBeenCalledWith("ready-workspace");
	});

	it("opens the workspace start page from the new workspace button", async () => {
		const user = userEvent.setup();
		const onOpenNewWorkspace = vi.fn();

		renderWithProviders(
			<WorkspacesSidebar
				groups={[]}
				archivedRows={[]}
				onOpenNewWorkspace={onOpenNewWorkspace}
			/>,
		);

		await user.click(screen.getByRole("button", { name: "New workspace" }));

		expect(screen.queryByPlaceholderText("Search repositories")).toBeNull();
		expect(screen.queryByText("Repositories")).toBeNull();
		expect(onOpenNewWorkspace).toHaveBeenCalledTimes(1);
	});

	it("opens a workspace context menu and calls mark as unread", async () => {
		const user = userEvent.setup();
		const onMarkWorkspaceUnread = vi.fn();

		renderWithProviders(
			<WorkspacesSidebar
				groups={[
					{
						id: "progress",
						label: "In progress",
						tone: "progress",
						rows: [
							{
								id: "ready-workspace",
								title: "Ready workspace",
								state: "ready",
								repoName: "helmor-core",
								hasUnread: false,
							},
						],
					},
				]}
				archivedRows={[]}
				onMarkWorkspaceUnread={onMarkWorkspaceUnread}
			/>,
		);

		fireEvent.contextMenu(
			screen.getByRole("button", { name: "Ready workspace" }),
		);
		await user.click(screen.getByText("Mark as unread"));

		expect(onMarkWorkspaceUnread).toHaveBeenCalledWith("ready-workspace");
	});

	it("allows marking the selected workspace as unread", async () => {
		const user = userEvent.setup();
		const onMarkWorkspaceUnread = vi.fn();

		renderWithProviders(
			<WorkspacesSidebar
				groups={[
					{
						id: "progress",
						label: "In progress",
						tone: "progress",
						rows: [
							{
								id: "selected-workspace",
								title: "Selected workspace",
								state: "ready",
								repoName: "helmor-core",
								hasUnread: false,
							},
						],
					},
				]}
				archivedRows={[]}
				selectedWorkspaceId="selected-workspace"
				onMarkWorkspaceUnread={onMarkWorkspaceUnread}
			/>,
		);

		fireEvent.contextMenu(
			screen.getByRole("button", { name: "Selected workspace" }),
		);
		await user.click(screen.getByText("Mark as unread"));

		expect(onMarkWorkspaceUnread).toHaveBeenCalledWith("selected-workspace");
	});

	it("uses unread emphasis without treating ready rows as selected", () => {
		renderWithProviders(
			<WorkspacesSidebar
				groups={[
					{
						id: "progress",
						label: "In progress",
						tone: "progress",
						rows: [
							{
								id: "selected-read",
								title: "Selected read",
								state: "ready",
								repoName: "helmor-core",
								hasUnread: false,
							},
							{
								id: "unselected-unread",
								title: "Unselected unread",
								state: "ready",
								repoName: "helmor-core",
								hasUnread: true,
							},
						],
					},
				]}
				archivedRows={[]}
				selectedWorkspaceId="selected-read"
			/>,
		);

		// Walk up past the `HyperText`-injected `<span class="inline-block">` to
		// the sidebar's own label span — that's where the font-weight classes
		// live now that branch/title text goes through the scramble animation.
		const selectedReadLabel = screen
			.getByText("Selected read")
			.closest("span.truncate");
		const unreadLabel = screen
			.getByText("Unselected unread")
			.closest("span.truncate");

		expect(selectedReadLabel?.className).toContain("font-medium");
		expect(selectedReadLabel?.className).not.toContain("font-semibold");
		expect(unreadLabel?.className).toContain("font-semibold");
	});

	it("reopens a collapsed group when selection moves into it", async () => {
		const user = userEvent.setup();
		const groups: WorkspaceGroup[] = [
			{
				id: "review",
				label: "In review",
				tone: "review",
				rows: [
					{
						id: "review-workspace",
						title: "Review workspace",
						state: "ready",
						repoName: "helmor-core",
					},
				],
			},
			{
				id: "progress",
				label: "In progress",
				tone: "progress",
				rows: [
					{
						id: "progress-workspace",
						title: "Progress workspace",
						state: "ready",
						repoName: "helmor-core",
					},
				],
			},
		];
		const { rerender } = renderWithProviders(
			<WorkspacesSidebar
				groups={groups}
				archivedRows={[]}
				selectedWorkspaceId="review-workspace"
			/>,
		);

		await user.click(screen.getByRole("button", { name: /^In progress/ }));

		expect(
			screen.queryByRole("button", { name: "Progress workspace" }),
		).not.toBeInTheDocument();

		rerender(
			<WorkspacesSidebar
				groups={groups}
				archivedRows={[]}
				selectedWorkspaceId="progress-workspace"
			/>,
		);

		await waitFor(() => {
			expect(
				screen.getByRole("button", { name: "Progress workspace" }),
			).toBeInTheDocument();
		});
	});

	it("opens archived and shows the selected workspace", async () => {
		const archivedRows = [
			{
				id: "archived-workspace",
				title: "Archived workspace",
				state: "archived" as const,
				repoName: "helmor-core",
			},
		];

		const { rerender } = renderWithProviders(
			<WorkspacesSidebar groups={[]} archivedRows={archivedRows} />,
		);

		rerender(
			<WorkspacesSidebar
				groups={[]}
				archivedRows={archivedRows}
				selectedWorkspaceId="archived-workspace"
			/>,
		);

		await waitFor(() => {
			expect(
				screen.getByRole("button", { name: "Archived workspace" }),
			).toBeInTheDocument();
		});
	});

	it("disables restore while a workspace is being restored", async () => {
		const user = userEvent.setup();
		const onRestoreWorkspace = vi.fn();

		renderWithProviders(
			<WorkspacesSidebar
				groups={[]}
				archivedRows={[
					{
						id: "archived-workspace",
						title: "Archived workspace",
						state: "archived",
						repoName: "helmor-core",
					},
				]}
				onRestoreWorkspace={onRestoreWorkspace}
				restoringWorkspaceId="archived-workspace"
			/>,
		);

		await user.click(screen.getByRole("button", { name: /^Archived/ }));
		const restoreButton = screen.getByRole("button", {
			name: "Restore workspace",
		});

		expect(restoreButton).toBeDisabled();
		await user.click(restoreButton);
		expect(onRestoreWorkspace).not.toHaveBeenCalled();
	});

	it("disables archive while another workspace mutation is running", async () => {
		const user = userEvent.setup();
		const onArchiveWorkspace = vi.fn();

		renderWithProviders(
			<WorkspacesSidebar
				groups={[
					{
						id: "progress",
						label: "In progress",
						tone: "progress",
						rows: [
							{
								id: "ready-workspace",
								title: "Ready workspace",
								state: "ready",
								repoName: "helmor-core",
							},
						],
					},
				]}
				archivedRows={[]}
				onArchiveWorkspace={onArchiveWorkspace}
				archivingWorkspaceIds={new Set(["ready-workspace"])}
			/>,
		);

		const archiveButton = screen.getByRole("button", {
			name: "Archive workspace",
		});

		expect(archiveButton).toBeDisabled();
		await user.click(archiveButton);
		expect(onArchiveWorkspace).not.toHaveBeenCalled();
	});

	it("shows unread indicators in inactive session tabs", () => {
		renderWithProviders(
			<WorkspacePanel
				workspace={null}
				sessions={[
					{
						id: "session-1",
						workspaceId: "workspace-1",
						title: "Unread session",
						agentType: "claude",
						status: "idle",
						permissionMode: "default",
						unreadCount: 1,
						fastMode: false,
						createdAt: "2026-04-03T00:00:00Z",
						updatedAt: "2026-04-03T00:00:00Z",
						isHidden: false,
						active: false,
					},
				]}
				selectedSessionId={null}
				sessionPanes={[
					{
						sessionId: "session-1",
						messages: [],
						sending: false,
						hasLoaded: true,
						presentationState: "presented",
					},
				]}
			/>,
		);

		expect(screen.getByLabelText("Unread session")).toBeInTheDocument();
	});

	it("keeps large threads on the progressive viewport while sending", () => {
		const messages = Array.from({ length: 30 }, (_, index) => ({
			role: "assistant" as const,
			id: `assistant-${index}`,
			createdAt: `2026-04-03T00:00:${String(index).padStart(2, "0")}Z`,
			content: [
				{
					type: "text" as const,
					id: `assistant-${index}:txt:0`,
					text: `message ${index} `.repeat(8),
				},
			],
			status: { type: "complete" as const, reason: "stop" as const },
		}));

		renderWithProviders(
			<WorkspacePanel
				workspace={null}
				sessions={[
					{
						id: "session-1",
						workspaceId: "workspace-1",
						title: "Streaming session",
						agentType: "claude",
						status: "idle",
						permissionMode: "default",
						unreadCount: 0,
						fastMode: false,
						createdAt: "2026-04-03T00:00:00Z",
						updatedAt: "2026-04-03T00:00:00Z",
						isHidden: false,
						active: true,
					},
				]}
				selectedSessionId="session-1"
				sending
				sessionPanes={[
					{
						sessionId: "session-1",
						messages,
						sending: true,
						hasLoaded: true,
						presentationState: "presented",
					},
				]}
			/>,
		);

		expect(
			screen.getByLabelText("Conversation rows for session session-1"),
		).toBeInTheDocument();
	});
});
