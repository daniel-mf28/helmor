import { Pause, Play, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { LocalLlmCatalogEntry } from "@/lib/api";
import { I18nText, useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { DownloadRow } from "./download-events";
import { formatBytes, formatEta } from "./format";
import { QuantBadge } from "./model-badges";

/** In-flight or paused downloads; hidden when there are none. */
export function DownloadsSection({
	rows,
	onPause,
	onResume,
	onCancel,
}: {
	rows: Array<{ entry: LocalLlmCatalogEntry; download: DownloadRow }>;
	onPause: (id: string) => void;
	onResume: (id: string) => void;
	onCancel: (id: string) => void;
}) {
	return (
		<div className="grid gap-2 rounded-md border border-border/50 bg-muted/20 p-3">
			<div className="text-mini uppercase tracking-wide text-muted-foreground">
				<I18nText source="downloads" />
			</div>
			<div className="grid gap-3">
				{rows.map(({ entry, download }) => (
					<DownloadRowView
						key={entry.id}
						entry={entry}
						download={download}
						onPause={() => onPause(entry.id)}
						onResume={() => onResume(entry.id)}
						onCancel={() => onCancel(entry.id)}
					/>
				))}
			</div>
		</div>
	);
}

function DownloadRowView({
	entry,
	download,
	onPause,
	onResume,
	onCancel,
}: {
	entry: LocalLlmCatalogEntry;
	download: DownloadRow;
	onPause: () => void;
	onResume: () => void;
	onCancel: () => void;
}) {
	const paused = download.state === "paused";
	return (
		<div className="grid gap-1.5 text-small">
			<div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
				<div className="flex min-w-0 items-center gap-2">
					<span className="truncate font-medium text-foreground">
						{entry.label}
					</span>
					<QuantBadge quant={entry.quant} />
				</div>
				<div className="flex shrink-0 items-center gap-1.5">
					{paused ? (
						<Button
							type="button"
							size="xs"
							variant="outline"
							onClick={onResume}
						>
							<Play className="size-3" strokeWidth={1.8} />
							<I18nText source="resume" />
						</Button>
					) : (
						<Button type="button" size="xs" variant="outline" onClick={onPause}>
							<Pause className="size-3" strokeWidth={1.8} />
							<I18nText source="pause" />
						</Button>
					)}
					<Button type="button" size="xs" variant="outline" onClick={onCancel}>
						<X className="size-3" strokeWidth={1.8} />
						<I18nText source="cancel" />
					</Button>
				</div>
			</div>
			<DownloadProgress
				downloaded={download.downloaded}
				total={download.total}
				bytesPerSec={download.bytesPerSec ?? 0}
				paused={paused}
			/>
		</div>
	);
}

function DownloadProgress({
	downloaded,
	total,
	bytesPerSec,
	paused,
}: {
	downloaded: number;
	total: number;
	bytesPerSec: number;
	paused: boolean;
}) {
	const { t, f } = useI18n();
	const hasTotal = total > 0 && downloaded <= total;
	const percent = hasTotal
		? Math.min(100, Math.round((downloaded / total) * 100))
		: null;
	const etaLabel =
		!paused && bytesPerSec > 0 && hasTotal && downloaded < total
			? formatEta((total - downloaded) / bytesPerSec)
			: null;
	return (
		<div className="grid gap-1">
			<div className="h-1 w-full overflow-hidden rounded-full bg-muted/40">
				{percent !== null ? (
					<div
						className={cn(
							"h-full transition-[width] duration-200 ease-out",
							paused ? "bg-foreground/30" : "bg-foreground/70",
						)}
						style={{ width: `${percent}%` }}
					/>
				) : (
					<div className="h-full w-1/3 animate-pulse bg-foreground/50" />
				)}
			</div>
			<div className="flex flex-wrap justify-between gap-x-2 text-mini tabular-nums text-muted-foreground">
				<span>
					{hasTotal
						? `${formatBytes(downloaded)} / ${formatBytes(total)}${percent !== null ? ` · ${percent}%` : ""}`
						: formatBytes(downloaded)}
				</span>
				<span>
					{paused
						? t("paused")
						: bytesPerSec > 0
							? `${formatBytes(bytesPerSec)}/s${etaLabel ? ` · ${f("settingsEtaLeft", { eta: etaLabel })}` : ""}`
							: downloaded === 0
								? t("connecting2")
								: null}
				</span>
			</div>
		</div>
	);
}
