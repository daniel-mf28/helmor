import { Cpu, Loader2, Moon } from "lucide-react";
import type { LocalLlmPhase, LocalLlmStatus } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { formatContext } from "./format";

const PHASE_LABEL: Record<LocalLlmPhase, string> = {
	disabled: "localLlmPhaseDisabled",
	stopped: "localLlmPhaseStopped",
	loading: "localLlmPhaseLoading",
	sleeping: "localLlmPhaseSleeping",
	ready: "localLlmPhaseReady",
	error: "localLlmPhaseError",
};

const PHASE_DOT: Record<LocalLlmPhase, string> = {
	disabled: "bg-muted-foreground/50",
	stopped: "bg-muted-foreground/50",
	loading: "bg-amber-500",
	sleeping: "bg-sky-500",
	ready: "bg-emerald-500",
	error: "bg-destructive",
};

/** Which phase to show: the backend's, except "no model" reads as such. */
export function displayPhase(
	status: LocalLlmStatus | undefined,
	hasModel: boolean,
): LocalLlmPhase | "noModel" {
	if (!status) return "stopped";
	if (status.phase === "stopped" && !hasModel) return "noModel";
	return status.phase;
}

/**
 * Status row. "Ready" only when the model is in memory; a live server
 * whose model was unloaded reads "Sleeping". The context pill shows what
 * the running server confirmed it allocated, never the saved value.
 */
export function StatusHeader({
	status,
	hasModel,
	activeModelLabel,
}: {
	status: LocalLlmStatus | undefined;
	hasModel: boolean;
	activeModelLabel: string | null;
}) {
	const { t, f } = useI18n();
	const phase = displayPhase(status, hasModel);
	const label =
		phase === "noModel" ? t("settingsStatusNoModel") : t(PHASE_LABEL[phase]);
	const dot = phase === "noModel" ? "bg-amber-500" : PHASE_DOT[phase];
	const live = status?.running ?? false;
	const liveContext = status?.liveContextSize ?? null;
	const port =
		live && status?.endpoint ? formatEndpointPort(status.endpoint) : null;

	return (
		<div className="grid min-w-0 gap-1.5">
			<div className="flex min-w-0 flex-wrap items-center gap-2">
				<Cpu className="size-4 shrink-0 text-muted-foreground" />
				<div
					role="status"
					aria-live="polite"
					className="flex min-w-0 items-center gap-1.5 rounded-md border border-border bg-background px-2 py-0.5 text-small"
				>
					<span
						className="flex size-3 shrink-0 items-center justify-center"
						aria-hidden
					>
						{phase === "loading" ? (
							<Loader2 className="size-3 animate-spin text-muted-foreground" />
						) : phase === "sleeping" ? (
							<Moon className="size-3 text-sky-500" />
						) : (
							<span className={cn("size-2 rounded-full", dot)} />
						)}
					</span>
					<span className="font-medium text-foreground">{label}</span>
					{port && status?.endpoint ? (
						<span
							className="font-mono text-mini tabular-nums text-muted-foreground/80"
							title={stripScheme(status.endpoint)}
						>
							{port}
						</span>
					) : null}
				</div>
				{live && activeModelLabel ? (
					<span
						className="min-w-0 truncate rounded-md border border-border bg-background px-2 py-0.5 text-small font-medium text-foreground"
						title={status?.liveModel ?? undefined}
					>
						{activeModelLabel}
					</span>
				) : null}
				{live && liveContext ? (
					<span
						className="flex shrink-0 items-center rounded-md border border-border bg-background px-2 py-0.5 text-small font-medium tabular-nums text-foreground"
						title={t("localLlmLiveContextHint")}
					>
						{formatContext(liveContext)}
					</span>
				) : null}
			</div>
			{phase === "sleeping" ? (
				<p className="text-small leading-5 text-muted-foreground">
					{t("localLlmSleepingHint")}
					{status?.livePromptCacheMib
						? ` ${f("localLlmSleepingCacheHint", {
								size: (status.livePromptCacheMib / 1024).toFixed(1),
							})}`
						: null}
				</p>
			) : null}
			{live && status?.pendingRestart ? (
				<p className="text-small leading-5 text-muted-foreground">
					{status.activeTurns > 0
						? f("localLlmPendingRestartBusy", {
								count: String(status.activeTurns),
							})
						: t("localLlmPendingRestart")}
				</p>
			) : null}
		</div>
	);
}

function stripScheme(url: string): string {
	return url.replace(/^https?:\/\//, "");
}

/** `http://127.0.0.1:52651` → `:52651`. Loopback host is noise. */
function formatEndpointPort(endpoint: string): string {
	try {
		const port = new URL(endpoint).port;
		if (port) return `:${port}`;
	} catch {
		// Fall through to the raw string if URL parsing fails.
	}
	return stripScheme(endpoint);
}
