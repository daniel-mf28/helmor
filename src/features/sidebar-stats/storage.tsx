// How much disk Helmor's workspaces take, and how much the Mac has left.
import { useQuery } from "@tanstack/react-query";
import type { StorageStats } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { storageStatsQueryOptions } from "@/lib/query-client";
import { formatBytes } from "./format";
import { StatLine, StatsSection } from "./parts";

export type RepoShare = { repoId: string; repoName: string; bytes: number };

/** Per-project totals, biggest first. */
export function repoShares(stats: StorageStats): RepoShare[] {
	const byRepo = new Map<string, RepoShare>();
	for (const workspace of stats.workspaces) {
		// Same folder as an earlier workspace — already counted.
		if (workspace.shared) continue;
		const share = byRepo.get(workspace.repoId);
		if (share) {
			share.bytes += workspace.bytes;
		} else {
			byRepo.set(workspace.repoId, {
				repoId: workspace.repoId,
				repoName: workspace.repoName,
				bytes: workspace.bytes,
			});
		}
	}
	return [...byRepo.values()].sort((a, b) => b.bytes - a.bytes);
}

// Shades for the split bar: biggest project darkest, the long tail fading out.
const SHARE_OPACITY = [0.6, 0.42, 0.28, 0.18];
// Biggest projects listed by name; the rest are only in the bar + total.
const TOP_PROJECTS = 3;

export function StorageSection({
	selectedWorkspaceId,
}: {
	selectedWorkspaceId: string | null;
}) {
	const { t } = useI18n();
	const {
		data: stats,
		isPending,
		isError,
	} = useQuery(storageStatsQueryOptions());

	if (isError) return null;
	if (isPending || !stats) {
		return (
			<StatsSection section="storage" title={t("sidebarStatsStorage")}>
				<div className="text-small text-muted-foreground">
					{t("sidebarStatsMeasuring")}
				</div>
			</StatsSection>
		);
	}

	const shares = repoShares(stats);
	const selected = selectedWorkspaceId
		? stats.workspaces.find((w) => w.workspaceId === selectedWorkspaceId)
		: undefined;
	// When the selected workspace IS its whole project, the project line
	// below already says the same number.
	const selectedProjectBytes = selected
		? shares.find((share) => share.repoId === selected.repoId)?.bytes
		: undefined;
	const showSelected = selected && selected.bytes !== selectedProjectBytes;

	return (
		<StatsSection
			section="storage"
			title={t("sidebarStatsStorage")}
			aside={formatBytes(stats.totalBytes)}
			bar={
				stats.totalBytes > 0 ? (
					<div className="flex h-[3px] gap-[2px] overflow-hidden rounded-full">
						{shares.map((share, index) => (
							<div
								key={share.repoId}
								title={`${share.repoName} · ${formatBytes(share.bytes)}`}
								className="h-full min-w-[2px] bg-foreground"
								style={{
									flexGrow: share.bytes,
									flexBasis: 0,
									opacity:
										SHARE_OPACITY[Math.min(index, SHARE_OPACITY.length - 1)],
								}}
							/>
						))}
					</div>
				) : null
			}
		>
			{selected && showSelected ? (
				<StatLine
					label={t("sidebarStatsThisWorkspace")}
					value={formatBytes(selected.bytes)}
				/>
			) : null}
			{shares.slice(0, TOP_PROJECTS).map((share) => (
				<StatLine
					key={share.repoId}
					label={share.repoName}
					value={formatBytes(share.bytes)}
				/>
			))}
			{stats.freeBytes !== null ? (
				<StatLine
					label={t("sidebarStatsFreeOnMac")}
					value={formatBytes(stats.freeBytes)}
				/>
			) : null}
		</StatsSection>
	);
}
