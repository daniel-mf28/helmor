import { AlertCircle, Check, CircleHelp, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import { I18nText, useI18n } from "@/lib/i18n";
import { errorMessage } from "./format";

type SaveState =
	| { kind: "idle" }
	| { kind: "saving" }
	| { kind: "saved" }
	| { kind: "error"; message: string };

const SAVED_FLASH_MS = 2000;

/**
 * Custom `.gguf` path. Saves on blur / Enter through `onSave`, which
 * validates the file and only then stores + loads it (one backend call,
 * so the start can't race the save). A rejected path keeps the typed
 * text and shows why; the saved model is left untouched.
 */
export function CustomModelPathSection({
	value,
	disabled,
	onSave,
}: {
	/** The saved path (empty when a catalog model is active). */
	value: string;
	disabled: boolean;
	onSave: (path: string) => Promise<void>;
}) {
	const { t, f } = useI18n();
	const [draft, setDraft] = useState(value);
	const [save, setSave] = useState<SaveState>({ kind: "idle" });
	// The saved value the draft was last synced from. A new saved value
	// (reload, picker, another window) replaces the draft unless the user
	// has typed something different from what was saved.
	const syncedValue = useRef(value);
	useEffect(() => {
		setDraft((current) =>
			current === syncedValue.current || current.trim() === value
				? value
				: current,
		);
		syncedValue.current = value;
	}, [value]);

	useEffect(() => {
		if (save.kind !== "saved") return;
		const timer = window.setTimeout(
			() => setSave({ kind: "idle" }),
			SAVED_FLASH_MS,
		);
		return () => window.clearTimeout(timer);
	}, [save.kind]);

	const commit = async () => {
		const trimmed = draft.trim();
		if (trimmed !== draft) setDraft(trimmed);
		if (trimmed === value) {
			if (save.kind === "error") setSave({ kind: "idle" });
			return;
		}
		setSave({ kind: "saving" });
		try {
			await onSave(trimmed);
			syncedValue.current = trimmed;
			setSave({ kind: "saved" });
		} catch (error) {
			setSave({ kind: "error", message: errorMessage(error) });
		}
	};

	const statusId = "local-llm-model-status";
	return (
		<div className="grid min-w-0 gap-1.5">
			<div className="flex items-center gap-1">
				<Label
					htmlFor="local-llm-model"
					className="text-small text-muted-foreground"
				>
					<I18nText source="customModelPath" />
				</Label>
				{/* SettingsDialog renders outside AppShell's TooltipProvider. */}
				<TooltipProvider>
					<Tooltip>
						<TooltipTrigger asChild>
							<button
								type="button"
								className="cursor-help text-muted-foreground hover:text-foreground"
								aria-label={t("aboutCustomModelPath")}
							>
								<CircleHelp className="size-3.5" strokeWidth={1.8} />
							</button>
						</TooltipTrigger>
						<TooltipContent
							side="top"
							className="max-w-[260px] text-mini leading-5"
						>
							<span>
								<I18nText source="point" /> <code>.gguf</code>{" "}
								<I18nText source="veDownloadedYourselfCuratedModelsAbove" />
							</span>
						</TooltipContent>
					</Tooltip>
				</TooltipProvider>
			</div>
			<Input
				id="local-llm-model"
				value={draft}
				placeholder="/path/to/model.gguf"
				disabled={disabled}
				title={draft}
				spellCheck={false}
				autoComplete="off"
				aria-invalid={save.kind === "error"}
				aria-describedby={save.kind === "idle" ? undefined : statusId}
				className="min-w-0 font-mono text-small"
				onChange={(event) => {
					setDraft(event.currentTarget.value);
					if (save.kind === "error") setSave({ kind: "idle" });
				}}
				onBlur={() => void commit()}
				onKeyDown={(event) => {
					if (event.key === "Enter") {
						event.preventDefault();
						event.currentTarget.blur();
					}
					if (event.key === "Escape") {
						setDraft(value);
						setSave({ kind: "idle" });
					}
				}}
			/>
			{save.kind === "idle" ? null : (
				<p
					id={statusId}
					role={save.kind === "error" ? "alert" : "status"}
					className={
						save.kind === "error"
							? "flex items-start gap-1.5 text-small leading-5 text-destructive"
							: "flex items-center gap-1.5 text-small text-muted-foreground"
					}
				>
					{save.kind === "saving" ? (
						<>
							<Loader2 className="size-3 animate-spin" />
							{t("localLlmCheckingModel")}
						</>
					) : save.kind === "saved" ? (
						<>
							<Check className="size-3" />
							{t("localLlmSaved")}
						</>
					) : (
						<>
							<AlertCircle className="mt-1 size-3 shrink-0" />
							<span className="min-w-0 break-words">
								{f("localLlmPathNotSaved", { error: save.message })}
							</span>
						</>
					)}
				</p>
			)}
		</div>
	);
}
