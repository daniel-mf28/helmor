import { Check, ChevronDown, Loader2 } from "lucide-react";
import { useState } from "react";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { type LocalLlmCatalogEntry, localLlmEntryTotalBytes } from "@/lib/api";
import { I18nText } from "@/lib/i18n";
import { ContextualActions } from "./contextual-actions";
import type { DownloadRow } from "./download-events";
import { formatBytes } from "./format";
import { ActiveBadge, QuantBadge, StateIndicator } from "./model-badges";

/// Sentinel selection value for the Curated Models picker. When the
/// user has a valid Custom model path, the dropdown includes a Custom
/// entry on top — selecting it focuses the panel on the custom path
/// without touching any catalog entry.
export const CUSTOM_SLOT_ID = "__custom__";

/** Dropdown picker. Trigger shows the currently selected entry; opening
 *  lets the user swap focus to any other model. The contextual CTA next
 *  to the trigger drives download / delete for catalog entries. */
export function ModelsSection({
	loading,
	selectedCatalogEntry,
	isCustomSelected,
	customBasename,
	customIsActive,
	recommendedEntryId,
	downloads,
	onSelect,
	discovered,
	activePath,
	onPickDiscovered,
	onDownload,
	onResume,
	onCancel,
	onDelete,
}: {
	discovered: { path: string; name: string; bytes: number }[];
	activePath: string;
	onPickDiscovered: (path: string) => void;
	loading: boolean;
	selectedCatalogEntry: LocalLlmCatalogEntry | null;
	/// `true` when the picker is focused on the Custom slot rather than
	/// any catalog entry.
	isCustomSelected: boolean;
	/// File basename to render in the Custom slot (path tail). Null when
	/// no Custom path is set.
	customBasename: string | null;
	/// `true` when the running server is loaded with the Custom path
	/// (not a catalog entry). Used to flag the Custom slot as live.
	customIsActive: boolean;
	recommendedEntryId: string | null;
	downloads: Record<string, DownloadRow>;
	/// Receives a catalog id or `CUSTOM_SLOT_ID`.
	onSelect: (id: string) => void;
	onDownload: (id: string) => void;
	onResume: (id: string) => void;
	onCancel: (id: string) => void;
	onDelete: (id: string) => void;
}) {
	const [open, setOpen] = useState(false);

	if (loading) {
		return (
			<div className="grid gap-1.5">
				<Label className="text-small text-muted-foreground">
					<I18nText source="models" />
				</Label>
				<div className="flex items-center gap-1.5 text-small text-muted-foreground">
					<Loader2 className="size-3 animate-spin" />
					<I18nText source="loadingModels" />
				</div>
			</div>
		);
	}
	if (!selectedCatalogEntry && !isCustomSelected) return null;

	const selectedState =
		selectedCatalogEntry !== null
			? (downloads[selectedCatalogEntry.id]?.state ?? "not_downloaded")
			: "not_downloaded";
	const isSelectedRecommended =
		selectedCatalogEntry !== null &&
		recommendedEntryId === selectedCatalogEntry.id;

	return (
		<div className="grid gap-1.5">
			<Label className="text-small text-muted-foreground">
				<I18nText source="models" />
			</Label>
			<div className="flex min-w-0 flex-wrap items-center gap-1.5">
				<DropdownMenu open={open} onOpenChange={setOpen}>
					<DropdownMenuTrigger asChild>
						<button
							type="button"
							className="flex h-8 min-w-0 flex-1 basis-48 cursor-pointer items-center justify-between gap-2 rounded-lg border border-border bg-background px-2.5 text-small hover:bg-muted/40"
						>
							{isCustomSelected ? (
								<>
									<div className="flex min-w-0 items-center gap-1.5">
										<span className="truncate font-medium text-foreground">
											<I18nText source="custom" />
										</span>
										{customBasename ? (
											<span className="truncate text-muted-foreground">
												{customBasename}
											</span>
										) : null}
									</div>
									<div className="flex shrink-0 items-center gap-2">
										{customIsActive ? <ActiveBadge /> : null}
										<ChevronDown
											className="size-3 text-muted-foreground"
											strokeWidth={2}
										/>
									</div>
								</>
							) : selectedCatalogEntry ? (
								<>
									<div className="flex min-w-0 items-center gap-1.5">
										<span className="truncate font-medium text-foreground">
											{selectedCatalogEntry.label}
										</span>
										<QuantBadge quant={selectedCatalogEntry.quant} />
									</div>
									<div className="flex shrink-0 items-center gap-2">
										<StateIndicator
											state={selectedState}
											recommended={isSelectedRecommended}
										/>
										{/* Right-align in a fixed slot so pill swaps
										    (Downloading ↔ Paused ↔ Downloaded ↔ none)
										    don't drag the bytes / chevron horizontally. */}
										<span className="min-w-[3.5rem] text-right tabular-nums text-muted-foreground">
											{formatBytes(
												localLlmEntryTotalBytes(selectedCatalogEntry),
											)}
										</span>
										<ChevronDown
											className="size-3 text-muted-foreground"
											strokeWidth={2}
										/>
									</div>
								</>
							) : null}
						</button>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						align="start"
						side="bottom"
						sideOffset={4}
						className="w-[min(440px,calc(100vw-2rem))]"
					>
						<DropdownMenuItem
							onClick={() => onSelect(CUSTOM_SLOT_ID)}
							className="flex flex-col items-start gap-0.5 py-2"
						>
							<div className="flex w-full items-center justify-between gap-2">
								<div className="flex min-w-0 items-center gap-1.5">
									{isCustomSelected ? (
										<Check className="size-3 shrink-0 text-foreground" />
									) : (
										<span className="size-3 shrink-0" />
									)}
									<span className="truncate font-medium text-foreground">
										<I18nText source="custom" />
									</span>
									{customBasename ? (
										<span className="truncate text-muted-foreground">
											{customBasename}
										</span>
									) : null}
								</div>
								<div className="flex shrink-0 items-center gap-2">
									{customIsActive ? <ActiveBadge /> : null}
								</div>
							</div>
							<p className="pl-[18px] text-mini leading-4 text-muted-foreground">
								<I18nText source="useOwnGgufFileSetPath" />
							</p>
						</DropdownMenuItem>
						{discovered.map((model) => (
							<DropdownMenuItem
								key={model.path}
								onClick={() => onPickDiscovered(model.path)}
								className="flex items-center justify-between gap-2 py-2"
							>
								<div className="flex min-w-0 items-center gap-1.5">
									{model.path === activePath ? (
										<Check className="size-3 shrink-0 text-foreground" />
									) : (
										<span className="size-3 shrink-0" />
									)}
									<span className="truncate font-medium text-foreground">
										{model.name}
									</span>
									<span className="shrink-0 text-muted-foreground">
										<I18nText source="localLlmOnThisMac" />
									</span>
								</div>
								<span className="shrink-0 tabular-nums text-muted-foreground">
									{formatBytes(model.bytes)}
								</span>
							</DropdownMenuItem>
						))}
					</DropdownMenuContent>
				</DropdownMenu>
				{/* Contextual download / delete buttons only apply to catalog
				    entries — Custom path activation goes through the
				    Custom Model Path input. */}
				{selectedCatalogEntry && !isCustomSelected ? (
					<ContextualActions
						state={selectedState}
						optionalComplete={
							downloads[selectedCatalogEntry.id]?.optionalComplete ?? true
						}
						onDownload={() => onDownload(selectedCatalogEntry.id)}
						onResume={() => onResume(selectedCatalogEntry.id)}
						onCancel={() => onCancel(selectedCatalogEntry.id)}
						onDelete={() => onDelete(selectedCatalogEntry.id)}
					/>
				) : null}
			</div>
		</div>
	);
}
