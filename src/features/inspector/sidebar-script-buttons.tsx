// Run / Setup / Terminal for the selected workspace, in the left sidebar.
// The output lives in the bottom scripts drawer; these only start things and
// bring the right tab forward. Sized for the narrowest sidebar.
import { useQuery } from "@tanstack/react-query";
import { Play, Square, SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import { InlineShortcutDisplay } from "@/features/shortcuts/shortcut-display";
import { loadRepoScripts } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useScriptStatus } from "./hooks/use-script-status";
import { ScriptStatusIcon } from "./script-status-icon";

export type ScriptsTab = "setup" | "run" | "terminal";

type Props = {
	workspaceId: string;
	repoId: string;
	activeRunActionId: string | null;
	setupCompletedAt: string | null;
	runShortcut: string | null;
	terminalShortcut: string | null;
	/** Start (or stop) the active run action — same as the Run shortcut. */
	onRun: () => void;
	/** Open the scripts drawer on a tab. */
	onShow: (tab: ScriptsTab) => void;
};

export function SidebarScriptButtons({
	workspaceId,
	repoId,
	activeRunActionId,
	setupCompletedAt,
	runShortcut,
	terminalShortcut,
	onRun,
	onShow,
}: Props) {
	const { t } = useI18n();
	// Same key as the inspector's own query, so the two share one fetch.
	const { data: scripts } = useQuery({
		queryKey: ["repoScripts", repoId, workspaceId],
		queryFn: () => loadRepoScripts(repoId, workspaceId),
		staleTime: 0,
	});
	const runActions = scripts?.runActions ?? [];
	const activeAction =
		runActions.find((action) => action.id === activeRunActionId) ??
		runActions[0] ??
		null;
	const runState = useScriptStatus(
		workspaceId,
		"run",
		runActions.length > 0,
		activeAction?.id ?? null,
	);
	const setupState = useScriptStatus(
		workspaceId,
		"setup",
		!!scripts?.setupScript?.trim(),
		null,
		setupCompletedAt,
	);
	const setupLabel = {
		success: t("setupCompleted"),
		failure: t("miscWorkspaceSetupFailed"),
		running: `${t("setup")} · ${t("running")}`,
		idle: t("setup"),
		"no-script": t("noSetupScriptConfigured"),
	}[setupState];
	const running = runState === "running";

	return (
		<div className="flex shrink-0 items-center gap-1.5" data-sidebar-scripts>
			<WithTip label={running ? t("stop") : t("run")} shortcut={runShortcut}>
				<Button
					variant="outline"
					size="xs"
					className="cursor-pointer gap-1.5 px-2 text-small"
					onClick={() => {
						// With nothing configured, land on the Run tab's own
						// "add a run script" prompt instead of doing nothing.
						if (activeAction) onRun();
						onShow("run");
					}}
				>
					{running ? (
						<Square className="size-3 shrink-0" strokeWidth={2} />
					) : (
						<Play className="size-3 shrink-0" strokeWidth={2} />
					)}
					<span className="truncate">{running ? t("stop") : t("run")}</span>
				</Button>
			</WithTip>
			<WithTip label={t("terminal")} shortcut={terminalShortcut}>
				<Button
					aria-label={t("terminal")}
					variant="outline"
					size="icon-xs"
					className="shrink-0 cursor-pointer"
					onClick={() => onShow("terminal")}
				>
					<SquareTerminal className="size-3.5" strokeWidth={1.8} />
				</Button>
			</WithTip>
			{setupState !== "no-script" && (
				<WithTip label={setupLabel}>
					<span
						role="img"
						aria-label={setupLabel}
						className="inline-flex shrink-0"
					>
						<ScriptStatusIcon state={setupState} />
					</span>
				</WithTip>
			)}
		</div>
	);
}

function WithTip({
	label,
	shortcut,
	children,
}: {
	label: string;
	shortcut?: string | null;
	children: ReactNode;
}) {
	return (
		<Tooltip>
			<TooltipTrigger asChild>{children}</TooltipTrigger>
			<TooltipContent
				side="top"
				sideOffset={4}
				className="flex h-[24px] items-center gap-2 rounded-md px-2 text-small leading-none"
			>
				<span className="leading-none">{label}</span>
				{shortcut ? (
					<InlineShortcutDisplay
						hotkey={shortcut}
						className="text-background/60"
					/>
				) : null}
			</TooltipContent>
		</Tooltip>
	);
}
