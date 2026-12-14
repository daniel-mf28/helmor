import { Badge } from "@/components/ui/badge";
import type { LocalLlmDownloadStatus } from "@/lib/api";
import { I18nText } from "@/lib/i18n";

export function ActiveBadge() {
	return (
		<Badge className="rounded-full border-foreground/30 bg-foreground/10 px-1.5 py-0 text-micro font-medium text-foreground">
			<I18nText source="active" />
		</Badge>
	);
}

export function QuantBadge({ quant }: { quant: string }) {
	return (
		<Badge
			variant="outline"
			className="rounded-sm px-1 py-0 text-micro font-normal text-muted-foreground"
		>
			{quant}
		</Badge>
	);
}

/** One status pill per row: in-flight states, Downloaded, or Recommended. */
export function StateIndicator({
	state,
	recommended,
}: {
	state: LocalLlmDownloadStatus["state"];
	recommended: boolean;
}) {
	if (state === "downloading") {
		return (
			<Badge className="rounded-full border-foreground/30 bg-foreground/10 px-1.5 py-0 text-micro font-medium text-foreground">
				<I18nText source="downloading" />
			</Badge>
		);
	}
	if (state === "paused") {
		return (
			<Badge className="rounded-full border-muted-foreground/30 bg-muted/40 px-1.5 py-0 text-micro font-medium text-muted-foreground">
				<I18nText source="paused" />
			</Badge>
		);
	}
	if (state === "failed") {
		return (
			<Badge className="rounded-full border-destructive/30 bg-destructive/15 px-1.5 py-0 text-micro font-medium text-destructive">
				<I18nText source="failed" />
			</Badge>
		);
	}
	if (state === "downloaded") {
		return (
			<Badge className="rounded-full border-muted-foreground/30 bg-muted/40 px-1.5 py-0 text-micro font-medium text-muted-foreground">
				<I18nText source="downloaded" />
			</Badge>
		);
	}
	if (!recommended) return null;
	return (
		<Badge className="rounded-full border-emerald-500/30 bg-emerald-500/15 px-1.5 py-0 text-micro font-medium text-emerald-700 dark:text-emerald-300">
			<I18nText source="recommended" />
		</Badge>
	);
}
