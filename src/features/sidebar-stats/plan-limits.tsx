// Plan limits for every configured Claude account plus Codex:
// how much of the current session window is LEFT (same reading as the
// composer's usage popover). Warn at 50% left and show danger
// at 20% left. Built for a narrow sidebar: one line per plan.
import { useQueries, useQuery } from "@tanstack/react-query";
import { ClaudeIcon, OpenAIIcon } from "@/components/icons";
import { buildClaudeAccounts } from "@/features/claude-accounts/accounts";
import {
	parseClaudeRateLimits,
	parseCodexRateLimits,
	type RateLimitWindowDisplay,
} from "@/features/composer/context-usage-ring/parse";
import { useI18n } from "@/lib/i18n";
import {
	claudeRateLimitsQueryOptions,
	codexRateLimitsQueryOptions,
} from "@/lib/query-client";
import { useSettings } from "@/lib/settings";
import { cn } from "@/lib/utils";
import { formatTimeUntil, planLimitTone } from "./format";
import { useNow } from "./hooks/use-now";
import { StatsSection, ThinBar } from "./parts";

/** How often the "resets in" countdown re-renders. Minute precision is all
 *  it shows, so 30 s keeps it at most half a minute behind. */
const COUNTDOWN_TICK_MS = 30_000;

export type PlanRow = {
	id: string;
	provider: "claude" | "codex";
	label: string;
	window: RateLimitWindowDisplay;
};

export function PlanLimits() {
	const { settings } = useSettings();
	const accounts = buildClaudeAccounts(settings);
	const now = useNow(COUNTDOWN_TICK_MS);

	const claudeResults = useQueries({
		queries: accounts.map((account) =>
			claudeRateLimitsQueryOptions(true, account.configDir),
		),
	});
	const { data: codexRaw = null } = useQuery(codexRateLimitsQueryOptions(true));

	const rows: PlanRow[] = [];
	accounts.forEach((account, index) => {
		const snapshot = parseClaudeRateLimits(claudeResults[index]?.data ?? null);
		if (!snapshot?.primary) return;
		rows.push({
			id: `claude:${account.id}`,
			provider: "claude",
			// The icon already says "Claude"; with several accounts the
			// account label alone tells them apart and stays short.
			label: accounts.length > 1 ? account.label : "Claude",
			window: snapshot.primary,
		});
	});
	const codexSnapshot = parseCodexRateLimits(codexRaw);
	if (codexSnapshot?.primary) {
		rows.push({
			id: "codex",
			provider: "codex",
			label: "GPT",
			window: codexSnapshot.primary,
		});
	}

	return <PlanRows rows={rows} now={now} />;
}

export function PlanRows({ rows, now }: { rows: PlanRow[]; now: number }) {
	const { t } = useI18n();
	if (rows.length === 0) return null;
	return (
		<StatsSection
			section="plans"
			title={t("sidebarStatsPlanLimits")}
			aside={t("sidebarStatsLeft")}
		>
			<div className="flex flex-col gap-2">
				{rows.map((row) => (
					<PlanLimitRow key={row.id} row={row} now={now} />
				))}
			</div>
		</StatsSection>
	);
}

export function PlanLimitRow({ row, now }: { row: PlanRow; now: number }) {
	const { t, f } = useI18n();
	const { window } = row;
	const left = Math.round(window.leftPercent);
	const tier = planLimitTone(left);
	// `now` comes from a ticking clock, so this stays live between fetches
	// (and goes blank once the reset moment passes, without waiting for one).
	const resetIn =
		window.resetsAt !== null ? formatTimeUntil(window.resetsAt, now) : null;
	const Icon = row.provider === "claude" ? ClaudeIcon : OpenAIIcon;

	return (
		<div
			className="flex flex-col gap-1"
			title={
				resetIn
					? `${row.label} · ${f("sidebarStatsResetsIn", { time: resetIn })}`
					: row.label
			}
		>
			<div className="flex items-center gap-1.5 text-small leading-none">
				<Icon className="size-3 shrink-0 text-muted-foreground" />
				<span className="min-w-0 truncate font-medium text-foreground">
					{row.label}
				</span>
				{resetIn ? (
					<span className="shrink-0 text-mini text-muted-foreground">
						{resetIn}
					</span>
				) : null}
				<span
					className={cn(
						"ml-auto shrink-0 pl-1 tabular-nums",
						tier === "danger"
							? "font-semibold text-destructive"
							: tier === "warning"
								? "font-semibold text-[color-mix(in_oklch,var(--status-warning)_70%,var(--sidebar-fg))]"
								: "text-foreground",
					)}
					aria-label={`${left}${t("left")}`}
				>
					{left}%
				</span>
			</div>
			<ThinBar fraction={window.leftPercent / 100} tone={tier} />
		</div>
	);
}
