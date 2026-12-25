// Bottom drawer under the chat: Setup / Run output and terminals. Replaces the
// right inspector column in conversation mode — the git changes list and
// actions it used to carry are simply not rendered here.
//
// The inspector stays mounted while the drawer is closed (height 0) so its
// shortcuts (run, toggle scripts, focus terminal) and running scripts keep
// working with nothing on screen.
import {
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useState,
} from "react";
import { useStore } from "zustand";
import { WorkspaceInspectorSidebar } from "@/features/inspector";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useSelectionStore } from "@/shell/controllers/selection-store-context";
import type { ShellInspectorPane } from "./shell-inspector-pane";

const HEIGHT_STORAGE_KEY = "helmor.scriptsDrawerHeight";
const DEFAULT_HEIGHT = 280;
const MIN_HEIGHT = 140;
// Leave room for the chat header + composer above the drawer.
const maxHeight = () => Math.max(MIN_HEIGHT, window.innerHeight - 260);

function clampHeight(height: number): number {
	return Math.min(maxHeight(), Math.max(MIN_HEIGHT, height));
}

function initialHeight(): number {
	try {
		const stored = Number(window.localStorage.getItem(HEIGHT_STORAGE_KEY));
		if (Number.isFinite(stored) && stored > 0) return clampHeight(stored);
	} catch {
		// Storage unavailable — fall through to the default.
	}
	return DEFAULT_HEIGHT;
}

type InspectorProps = Parameters<typeof ShellInspectorPane>[0];

type Props = Pick<
	InspectorProps,
	| "workspaceId"
	| "workspaceRootPath"
	| "selectedWorkspaceDetail"
	| "preferredEditor"
	| "onOpenEditorFile"
	| "onOpenSettings"
> & {
	open: boolean;
	onToggle: () => void;
};

export function ShellScriptsDrawer({
	open,
	onToggle,
	workspaceId,
	workspaceRootPath,
	selectedWorkspaceDetail,
	preferredEditor,
	onOpenEditorFile,
	onOpenSettings,
}: Props) {
	const { t } = useI18n();
	const [height, setHeight] = useState(initialHeight);
	const [resizing, setResizing] = useState(false);
	const displayedSessionId = useStore(
		useSelectionStore(),
		(s) => s.displayedSessionId,
	);

	const handleResizeStart = useCallback(
		(event: ReactPointerEvent<HTMLDivElement>) => {
			event.preventDefault();
			const startY = event.clientY;
			const startHeight = height;
			let latest = startHeight;
			setResizing(true);
			const onMove = (move: PointerEvent) => {
				// Dragging up grows the drawer.
				latest = clampHeight(startHeight + (startY - move.clientY));
				setHeight(latest);
			};
			const onUp = () => {
				window.removeEventListener("pointermove", onMove);
				window.removeEventListener("pointerup", onUp);
				setResizing(false);
				try {
					window.localStorage.setItem(HEIGHT_STORAGE_KEY, String(latest));
				} catch {
					// Non-fatal: the height just won't persist.
				}
			};
			window.addEventListener("pointermove", onMove);
			window.addEventListener("pointerup", onUp);
		},
		[height],
	);

	return (
		<section
			aria-label={t("scriptsDrawer")}
			aria-hidden={!open}
			data-shell-pane="scripts-drawer"
			data-open={open ? "true" : "false"}
			className={cn(
				"relative shrink-0 overflow-hidden bg-inspector",
				open && "border-t border-border/60",
				!open && "pointer-events-none",
				resizing
					? "select-none transition-none"
					: "transition-[height] duration-[220ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none",
			)}
			style={{ height: open ? height : 0 }}
		>
			{open ? (
				<div
					role="separator"
					aria-orientation="horizontal"
					aria-label={t("resizeScriptsDrawer")}
					aria-valuenow={height}
					aria-valuemin={MIN_HEIGHT}
					onPointerDown={handleResizeStart}
					className="absolute inset-x-0 top-0 z-20 h-1.5 cursor-row-resize hover:bg-ring/30"
				/>
			) : null}
			{/* Fixed inner height so closing slides the content away instead of
			    squashing a live terminal through every intermediate size. */}
			<div style={{ height }}>
				<WorkspaceInspectorSidebar
					scriptsOnly
					drawerOpen={open}
					onToggleDrawer={onToggle}
					workspaceId={workspaceId}
					workspaceRootPath={workspaceRootPath}
					workspaceState={selectedWorkspaceDetail?.state ?? null}
					workspaceSetupCompletedAt={
						selectedWorkspaceDetail?.setupCompletedAt ?? null
					}
					workspaceActiveRunActionId={
						selectedWorkspaceDetail?.activeRunActionId ?? null
					}
					repoId={selectedWorkspaceDetail?.repoId ?? null}
					workspaceBranch={selectedWorkspaceDetail?.branch ?? null}
					workspaceRemote={selectedWorkspaceDetail?.remote ?? null}
					workspaceRemoteUrl={selectedWorkspaceDetail?.remoteUrl ?? null}
					editorMode={false}
					preferredEditor={preferredEditor}
					onOpenEditorFile={onOpenEditorFile}
					currentSessionId={displayedSessionId}
					onOpenSettings={onOpenSettings}
				/>
			</div>
		</section>
	);
}
