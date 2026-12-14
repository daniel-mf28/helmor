import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { I18nText, useI18n, useLocalizedNode } from "@/lib/i18n";
import {
	LOCAL_LLM_IDLE_SLEEP_CHOICES,
	type LocalLlmSettings,
} from "@/lib/settings";
import type { LocalLlmField } from "./hooks/use-local-llm-field-save";

/**
 * How local-model chats behave: thinking on/off, whether project
 * sessions read the project's instruction files, and when an unused
 * model is unloaded, and whether chats are kept on disk between turns.
 * Each control saves only its own field (see `useLocalLlmFieldSave`); the
 * backend applies launch settings (thinking, idle unload, chats on disk)
 * to a running server when no chat is using it.
 */
export function LocalLlmBehaviorSection({
	values: local,
	onSave,
}: {
	/** Saved values with any in-flight choices applied. */
	values: LocalLlmSettings;
	onSave: <K extends LocalLlmField>(
		field: K,
		value: LocalLlmSettings[K],
	) => unknown;
}) {
	const { t, f } = useI18n();

	return (
		<div className="flex flex-col gap-3 border-t border-border/50 pt-3">
			<BehaviorRow
				title="localLlmThinking"
				description="localLlmThinkingDescription"
				checked={local.thinking}
				onCheckedChange={(thinking) => onSave("thinking", thinking)}
			/>
			<BehaviorRow
				title="localLlmReadProjectInstructions"
				description="localLlmReadProjectInstructionsDescription"
				checked={local.readProjectInstructions}
				onCheckedChange={(read) => onSave("readProjectInstructions", read)}
			/>
			<BehaviorRow
				title="localLlmChatStateOnDisk"
				description="localLlmChatStateOnDiskDescription"
				checked={local.chatStateOnDisk}
				onCheckedChange={(on) => onSave("chatStateOnDisk", on)}
			/>
			<div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
				<div className="min-w-[12rem] flex-1">
					<div
						id="local-llm-idle-title"
						className="text-ui font-medium leading-snug text-foreground"
					>
						<I18nText source="localLlmIdleUnload" />
					</div>
					<p className="mt-1 text-small leading-snug text-muted-foreground">
						<I18nText source="localLlmIdleUnloadDescription" />
					</p>
				</div>
				<ToggleGroup
					type="single"
					aria-labelledby="local-llm-idle-title"
					value={String(local.idleSleepMinutes)}
					onValueChange={(value) => {
						const minutes = Number(value);
						if (
							value !== "" &&
							(LOCAL_LLM_IDLE_SLEEP_CHOICES as readonly number[]).includes(
								minutes,
							)
						) {
							onSave("idleSleepMinutes", minutes);
						}
					}}
					className="flex-wrap gap-1"
				>
					{LOCAL_LLM_IDLE_SLEEP_CHOICES.map((minutes) => {
						const label =
							minutes === 0
								? t("localLlmIdleNever")
								: f("localLlmIdleMinutes", { minutes: String(minutes) });
						return (
							<ToggleGroupItem
								key={minutes}
								value={String(minutes)}
								aria-label={label}
								className="h-7 rounded-md px-2.5 text-small font-medium text-muted-foreground data-[state=on]:bg-accent data-[state=on]:text-foreground"
							>
								{label}
							</ToggleGroupItem>
						);
					})}
				</ToggleGroup>
			</div>
		</div>
	);
}

function BehaviorRow({
	title,
	description,
	checked,
	onCheckedChange,
}: {
	title: string;
	description: string;
	checked: boolean;
	onCheckedChange: (checked: boolean) => unknown;
}) {
	const label = useLocalizedNode(title);
	return (
		<div className="flex items-start justify-between gap-3">
			<div className="min-w-0 flex-1">
				<div className="text-ui font-medium leading-snug text-foreground">
					<I18nText source={title} />
				</div>
				<p className="mt-1 text-small leading-snug text-muted-foreground">
					<I18nText source={description} />
				</p>
			</div>
			<Switch
				aria-label={typeof label === "string" ? label : title}
				checked={checked}
				onCheckedChange={(next) => {
					onCheckedChange(next);
				}}
			/>
		</div>
	);
}
