import { Download, Play, RotateCcw, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { LocalLlmDownloadStatus } from "@/lib/api";
import { I18nText } from "@/lib/i18n";

/** Selection = activation, so there's no "Use this model" button; only
 *  what fits the entry's download state. */
export function ContextualActions({
	state,
	optionalComplete,
	onDownload,
	onResume,
	onCancel,
	onDelete,
}: {
	state: LocalLlmDownloadStatus["state"];
	/** `false` when essentials are on disk but an optional companion
	 *  (e.g. the vision mmproj) is still missing. */
	optionalComplete: boolean;
	onDownload: () => void;
	onResume: () => void;
	onCancel: () => void;
	onDelete: () => void;
}) {
	if (state === "downloaded") {
		return (
			<>
				{optionalComplete ? null : (
					<Button
						type="button"
						size="sm"
						variant="default"
						onClick={onDownload}
					>
						<Download className="size-3.5" strokeWidth={1.8} />
						<I18nText source="addVision" />
					</Button>
				)}
				<Button
					type="button"
					size="sm"
					variant="destructive"
					onClick={onDelete}
				>
					<Trash2 className="size-3.5" strokeWidth={1.8} />
					<I18nText source="delete" />
				</Button>
			</>
		);
	}
	if (state === "downloading") {
		return (
			<Button type="button" size="sm" variant="destructive" onClick={onCancel}>
				<X className="size-3.5" strokeWidth={1.8} />
				<I18nText source="cancel" />
			</Button>
		);
	}
	if (state === "paused" || state === "failed") {
		return (
			<>
				<Button
					type="button"
					size="sm"
					variant="default"
					onClick={state === "paused" ? onResume : onDownload}
				>
					{state === "paused" ? (
						<Play className="size-3.5" strokeWidth={1.8} />
					) : (
						<RotateCcw className="size-3.5" strokeWidth={1.8} />
					)}
					<I18nText source={state === "paused" ? "resume" : "retry"} />
				</Button>
				<Button
					type="button"
					size="sm"
					variant="destructive"
					onClick={onCancel}
				>
					<X className="size-3.5" strokeWidth={1.8} />
					<I18nText source="cancel" />
				</Button>
			</>
		);
	}
	return (
		<Button type="button" size="sm" variant="default" onClick={onDownload}>
			<Download className="size-3.5" strokeWidth={1.8} />
			<I18nText source="download" />
		</Button>
	);
}
