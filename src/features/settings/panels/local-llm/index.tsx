import { useQueryClient } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Switch } from "@/components/ui/switch";
import {
	cancelLocalLlmDownload,
	type LocalLlmCatalogEntry,
	localLlmEntryTotalBytes,
	pauseLocalLlmDownload,
	selectLocalLlmModel,
	setLocalLlmContextOverride,
	startLocalLlmDownload,
} from "@/lib/api";
import { I18nText, useI18n } from "@/lib/i18n";
import { helmorQueryKeys } from "@/lib/query-client";
import type { AppSettings } from "@/lib/settings";
import { SettingsReleaseBadge } from "../../components/release-marker";
import { LocalLlmBehaviorSection } from "./behavior";
import { ContextSelector } from "./context-selector";
import { CustomModelPathSection } from "./custom-model-path";
import type { DownloadRow } from "./download-events";
import { DownloadsSection } from "./downloads-section";
import { errorMessage, formatBytes } from "./format";
import {
	LOCAL_LLM_STATUS_KEY,
	useLocalLlmData,
} from "./hooks/use-local-llm-data";
import { useLocalLlmFieldSave } from "./hooks/use-local-llm-field-save";
import { useModelSelection } from "./hooks/use-model-selection";
import { CUSTOM_SLOT_ID, ModelsSection } from "./models-section";
import { NoticeBanner } from "./notice-banner";
import { StatusHeader } from "./status-header";

export { LOCAL_LLM_STATUS_KEY };

export function LocalLlmPanel({ settings }: { settings: AppSettings }) {
	const queryClient = useQueryClient();
	const { f } = useI18n();
	const data = useLocalLlmData();
	const { status, catalog, downloads } = data;
	const fields = useLocalLlmFieldSave(settings.localLlm);
	const local = fields.values;

	// Last failed model pick / activation, until the next one succeeds.
	// Path, context and toggle errors are shown next to their controls.
	const [actionError, setActionError] = useState<string | null>(null);

	const invalidateStatus = () =>
		queryClient.invalidateQueries({ queryKey: LOCAL_LLM_STATUS_KEY });

	// The model picker's "On this Mac" section exists only while Local LLM
	// is on with a model selected, so refresh it when either changes.
	const savedEnabled = settings.localLlm.enabled;
	const savedModel = settings.localLlm.model;
	useEffect(() => {
		void savedEnabled;
		void savedModel;
		void queryClient.invalidateQueries({
			queryKey: helmorQueryKeys.agentModelSections,
		});
	}, [queryClient, savedEnabled, savedModel]);

	const selection = useModelSelection({
		local: settings.localLlm,
		status,
		catalog,
		downloads,
		onActivated: () => void invalidateStatus(),
		onError: setActionError,
	});

	const hasModel = settings.localLlm.model.trim().length > 0;

	// Saved by Rust (persist + SettingsChanged + apply). Errors propagate
	// to the control that asked, which shows them in place.
	const commitContextOverride = async (entryId: string, tokens: number) => {
		try {
			await setLocalLlmContextOverride(entryId, tokens);
		} finally {
			void invalidateStatus();
		}
	};
	const selectModelPath = async (path: string) => {
		try {
			await selectLocalLlmModel(path);
		} finally {
			void invalidateStatus();
			void queryClient.invalidateQueries({ queryKey: ["localLlmInspect"] });
		}
	};

	// Two-step delete for already-downloaded models.
	const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
	const deleteTargetEntry = useMemo(
		() => catalog.find((entry) => entry.id === deleteTargetId) ?? null,
		[catalog, deleteTargetId],
	);

	const activeOrPaused = useMemo(() => {
		const rows: Array<{ entry: LocalLlmCatalogEntry; download: DownloadRow }> =
			[];
		for (const entry of catalog) {
			const row = downloads[entry.id];
			if (row && (row.state === "downloading" || row.state === "paused")) {
				rows.push({ entry, download: row });
			}
		}
		return rows;
	}, [catalog, downloads]);

	// Friendly label of the model the running server actually loaded.
	const activeModelLabel = useMemo(() => {
		const live = status?.liveModel;
		if (!live) return null;
		const fromCatalog = catalog.find((entry) =>
			live.endsWith(`local-llm/models/${entry.files[0]}`),
		);
		if (fromCatalog) return fromCatalog.label;
		const tail = live.split("/").pop();
		return tail && tail.length > 0 ? tail : null;
	}, [status?.liveModel, catalog]);

	// A model can still be in memory right after switching off (the stop
	// is in progress): keep showing what it's doing until it's gone.
	const showStatus =
		local.enabled || Boolean(status?.running) || status?.phase === "loading";
	const loading = status?.phase === "loading";
	const toggleFailure =
		fields.failure && fields.failure.field === "enabled"
			? fields.failure
			: null;
	const behaviorFailure =
		fields.failure && fields.failure.field !== "enabled"
			? fields.failure
			: null;

	return (
		<div className="flex min-w-0 flex-col gap-3 py-5">
			<div className="flex items-start justify-between gap-3">
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-1.5 text-ui font-medium leading-snug text-foreground">
						<span className="min-w-0">
							<I18nText source="localLlm" />
						</span>
						<SettingsReleaseBadge marker={{ kind: "feature" }} />
					</div>
					<p className="mt-1 text-small leading-snug text-muted-foreground">
						<I18nText source="powersSessionTitleBranchNameGeneration" />
					</p>
				</div>
				<Switch
					aria-label="Local LLM"
					checked={local.enabled}
					onCheckedChange={(enabled) => {
						void fields.save("enabled", enabled).then(() => {
							void invalidateStatus();
							void queryClient.invalidateQueries({
								queryKey: helmorQueryKeys.agentModelSections,
							});
						});
					}}
				/>
			</div>
			{toggleFailure ? (
				<NoticeBanner tone="error" icon={<AlertCircle className="size-3.5" />}>
					{f("localLlmSaveFailed", { error: toggleFailure.message })}
				</NoticeBanner>
			) : null}
			{actionError ? (
				<NoticeBanner tone="error" icon={<AlertCircle className="size-3.5" />}>
					{actionError}
				</NoticeBanner>
			) : null}
			{showStatus ? (
				<StatusHeader
					status={status}
					hasModel={hasModel}
					activeModelLabel={activeModelLabel}
				/>
			) : null}
			{local.enabled ? (
				<div className="flex w-full min-w-0 flex-col gap-3">
					{!hasModel ? (
						<NoticeBanner tone="warning">
							<I18nText source="noModelSelectedPickOneFrom" />
						</NoticeBanner>
					) : null}
					{status?.lastError && !loading ? (
						<NoticeBanner
							tone="error"
							icon={<AlertCircle className="size-3.5" />}
						>
							{status.lastError}
						</NoticeBanner>
					) : null}

					<LocalLlmBehaviorSection values={local} onSave={fields.save} />
					{behaviorFailure ? (
						<NoticeBanner
							tone="error"
							icon={<AlertCircle className="size-3.5" />}
						>
							{f("localLlmSaveFailed", { error: behaviorFailure.message })}
						</NoticeBanner>
					) : null}

					<ModelsSection
						loading={data.catalogLoading}
						selectedCatalogEntry={selection.selectedEntry}
						isCustomSelected={selection.isCustomSelected}
						customBasename={selection.customBasename}
						customIsActive={
							Boolean(selection.customPath) &&
							status?.liveModel === selection.customPath
						}
						recommendedEntryId={data.recommendedEntryId}
						downloads={downloads}
						onSelect={selection.setSelectedId}
						discovered={data.discovered}
						activePath={settings.localLlm.model}
						onPickDiscovered={(path) => {
							selection.setSelectedId(CUSTOM_SLOT_ID);
							selectModelPath(path)
								.then(() => setActionError(null))
								.catch((error) => setActionError(errorMessage(error)));
						}}
						onDownload={(id) => void startLocalLlmDownload(id)}
						onResume={(id) => void startLocalLlmDownload(id)}
						onCancel={(id) => void cancelLocalLlmDownload(id)}
						onDelete={setDeleteTargetId}
					/>

					{activeOrPaused.length > 0 ? (
						<DownloadsSection
							rows={activeOrPaused}
							onPause={(id) => void pauseLocalLlmDownload(id)}
							onResume={(id) => void startLocalLlmDownload(id)}
							onCancel={(id) => void cancelLocalLlmDownload(id)}
						/>
					) : null}

					{selection.isCustomSelected ? (
						<CustomModelPathSection
							value={selection.customPath}
							disabled={false}
							onSave={selectModelPath}
						/>
					) : null}

					{selection.contextTarget ? (
						<ContextSelector
							target={{
								id: selection.contextTarget.id,
								modelMaxContextTokens:
									selection.contextTarget.inspect.contextLength,
								budget: selection.contextTarget.inspect.budget,
								fitsMinContext: selection.contextTarget.inspect.fitsMinContext,
							}}
							currentTokens={selection.contextTarget.tokens}
							defaultTokens={
								selection.contextTarget.inspect.defaultContextTokens
							}
							onCommit={commitContextOverride}
						/>
					) : null}
				</div>
			) : null}
			<ConfirmDialog
				open={deleteTargetId !== null}
				onOpenChange={(open) => {
					if (!open) setDeleteTargetId(null);
				}}
				title="deleteModel"
				description={
					deleteTargetEntry ? (
						<>
							<I18nText source="willRemove" />{" "}
							<span className="font-medium text-foreground">
								{deleteTargetEntry.label}
							</span>{" "}
							({formatBytes(localLlmEntryTotalBytes(deleteTargetEntry))}
							<I18nText source="fromDiskLlHaveDownloadAgain" />
						</>
					) : (
						"settingsRemoveModelFromDisk"
					)
				}
				confirmLabel="delete"
				onConfirm={() => {
					if (deleteTargetId) void cancelLocalLlmDownload(deleteTargetId);
					setDeleteTargetId(null);
				}}
			/>
		</div>
	);
}
