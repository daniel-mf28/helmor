import { AlertCircle, Check, CircleHelp, Loader2, Undo2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import type { LocalLlmMemoryBudget } from "@/lib/api";
import { I18nText, useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { errorMessage, formatContext, gbNumber } from "./format";
import { estimateMemory } from "./memory";

const CONTEXT_STEP = 4096;
const MIN_CONTEXT_TOKENS = 4096;

function snapContext(value: number, max: number): number {
	const snapped = Math.round(value / CONTEXT_STEP) * CONTEXT_STEP;
	return Math.min(Math.max(snapped, MIN_CONTEXT_TOKENS), max);
}

export type ContextSelectorTarget = {
	/// Settings-map key the override is persisted under. Catalog entries
	/// use their `id`; custom paths use `custom:<absolute-path>` (matches
	/// the Rust-side `custom_override_key`).
	id: string;
	modelMaxContextTokens: number;
	budget: LocalLlmMemoryBudget;
	/// Even the smallest context doesn't fit with the system reserve.
	fitsMinContext: boolean;
};

type SaveState =
	| { kind: "idle" }
	| { kind: "saving" }
	| { kind: "saved" }
	| { kind: "error"; message: string };

/** Slider for the runtime `-c` value plus a memory ESTIMATE (file sizes
 *  + GGUF header — never a measurement). Dragging previews; Apply saves
 *  through the backend, which re-publishes settings so `currentTokens`
 *  is always the saved value. Wraps onto extra lines in narrow panes. */
export function ContextSelector({
	target,
	currentTokens,
	defaultTokens,
	onCommit,
}: {
	target: ContextSelectorTarget;
	/** Saved context for this model (override or default). */
	currentTokens: number | null;
	/** Hardware-aware default; Reset snaps back to it. */
	defaultTokens: number;
	onCommit: (entryId: string, tokens: number) => Promise<void>;
}) {
	const { t, f } = useI18n();
	const maxTokens = target.modelMaxContextTokens;
	const [pending, setPending] = useState<number | null>(null);
	const [save, setSave] = useState<SaveState>({ kind: "idle" });

	useEffect(() => {
		// Drop the preview whenever the saved value updates (apply
		// succeeded, or the user switched to a different model).
		setPending(null);
	}, [currentTokens, target.id]);

	useEffect(() => {
		if (save.kind !== "saved") return;
		const timer = window.setTimeout(() => setSave({ kind: "idle" }), 2000);
		return () => window.clearTimeout(timer);
	}, [save.kind]);

	if (!currentTokens) return null;

	const effective = pending ?? currentTokens;
	const hasPending = pending !== null && pending !== currentTokens;
	const estimate = estimateMemory(target.budget, effective);
	const fitColor =
		estimate.fit === "over"
			? "text-destructive"
			: estimate.fit === "tight"
				? "text-amber-600 dark:text-amber-400"
				: "text-muted-foreground";
	const saving = save.kind === "saving";
	const canReset =
		!saving && (pending !== null || currentTokens !== defaultTokens);
	// Over-RAM is a warning, not a block: macOS pages model weights from
	// disk, so some setups still run (slower) past the estimate.
	const canApply = hasPending && !saving;

	const commit = async (tokens: number) => {
		setSave({ kind: "saving" });
		try {
			await onCommit(target.id, tokens);
			setSave({ kind: "saved" });
		} catch (error) {
			setSave({ kind: "error", message: errorMessage(error) });
		}
	};

	const total = gbNumber(estimate.totalBytes);
	const ram = estimate.totalRamBytes ? gbNumber(estimate.totalRamBytes) : null;

	return (
		<div className="grid min-w-0 gap-1.5 text-small">
			<div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
				<div className="flex shrink-0 items-center gap-1">
					<Label
						id="local-llm-context-label"
						className="text-small text-muted-foreground"
					>
						<I18nText source="context" />
					</Label>
					{/* SettingsDialog renders outside AppShell's TooltipProvider. */}
					<TooltipProvider>
						<Tooltip>
							<TooltipTrigger asChild>
								<button
									type="button"
									className="cursor-help text-muted-foreground hover:text-foreground"
									aria-label={t("whatContextSize")}
								>
									<CircleHelp className="size-3.5" strokeWidth={1.8} />
								</button>
							</TooltipTrigger>
							<TooltipContent
								side="top"
								className="max-w-[280px] text-mini leading-5"
							>
								<I18nText source="totalTokenBudgetInputGeneratedOutput" />
								<br />
								<br />
								<I18nText source="ifReUnsureDefault" />
								{formatContext(defaultTokens)}
								<I18nText source="sizedFitHardwareLeave" />
							</TooltipContent>
						</Tooltip>
					</TooltipProvider>
				</div>

				<div className="flex min-w-[10rem] flex-1 basis-40 items-center gap-2">
					<Slider
						className="min-w-0 flex-1"
						aria-labelledby="local-llm-context-label"
						value={[effective]}
						min={MIN_CONTEXT_TOKENS}
						max={maxTokens}
						step={CONTEXT_STEP}
						disabled={saving}
						onValueChange={(values) => {
							const raw = values[0] ?? currentTokens;
							setPending(snapContext(raw, maxTokens));
							if (save.kind === "error") setSave({ kind: "idle" });
						}}
					/>
					{/* Fixed width, right-aligned: digits grow leftward. */}
					<span
						className={cn(
							"w-11 shrink-0 text-right font-medium tabular-nums",
							hasPending ? "text-primary" : "text-foreground",
						)}
					>
						{formatContext(effective)}
					</span>
				</div>

				<div className="ml-auto flex shrink-0 items-center gap-1.5">
					<Button
						type="button"
						size="xs"
						variant="ghost"
						disabled={!canReset}
						onClick={() => {
							if (pending !== null) {
								setPending(null);
								return;
							}
							if (currentTokens !== defaultTokens) {
								void commit(defaultTokens);
							}
						}}
						title={t(
							pending !== null
								? "settingsDiscardPendingChange"
								: "resetDefault",
						)}
					>
						<Undo2 className="size-3" strokeWidth={1.8} />
						<I18nText source="reset" />
					</Button>
					<Button
						type="button"
						size="xs"
						variant="default"
						disabled={!canApply}
						onClick={() => {
							if (pending !== null) void commit(pending);
						}}
					>
						{saving ? <Loader2 className="size-3 animate-spin" /> : null}
						<I18nText source="apply" />
					</Button>
				</div>
			</div>

			{/* Estimate readout wraps instead of overflowing. Color carries
			    the fit; the sentence below says it in words. */}
			<p
				className={cn("min-w-0 break-words tabular-nums", fitColor)}
				title={t("localLlmMemoryEstimateNote")}
			>
				{ram
					? f("localLlmMemoryEstimate", { total, ram })
					: f("localLlmMemoryEstimateNoRam", { total })}{" "}
				<span className="text-muted-foreground">
					{f("localLlmMemoryBreakdown", {
						model: gbNumber(estimate.weightBytes),
						chat: gbNumber(estimate.chatBytes),
						cache: gbNumber(estimate.promptCacheBytes),
						runtime: gbNumber(estimate.runtimeBytes),
					})}
				</span>
			</p>
			{!target.fitsMinContext ? (
				<p className="text-small leading-5 text-destructive">
					{t("localLlmMemoryNoFit")}
				</p>
			) : estimate.fit === "over" ? (
				<p className="text-small leading-5 text-destructive">
					{t("localLlmMemoryOver")}
				</p>
			) : estimate.fit === "tight" ? (
				<p className="text-small leading-5 text-amber-600 dark:text-amber-400">
					{t("localLlmMemoryTight")}
				</p>
			) : null}

			{save.kind === "idle" ? null : (
				<p
					role={save.kind === "error" ? "alert" : "status"}
					className={cn(
						"flex items-center gap-1.5",
						save.kind === "error"
							? "text-destructive"
							: "text-muted-foreground",
					)}
				>
					{save.kind === "saving" ? (
						<>
							<Loader2 className="size-3 animate-spin" />
							{t("localLlmSaving")}
						</>
					) : save.kind === "saved" ? (
						<>
							<Check className="size-3" />
							{t("localLlmSaved")}
						</>
					) : (
						<>
							<AlertCircle className="size-3 shrink-0" />
							<span className="min-w-0 break-words">
								{f("localLlmSaveFailed", { error: save.message })}
							</span>
						</>
					)}
				</p>
			)}
		</div>
	);
}
