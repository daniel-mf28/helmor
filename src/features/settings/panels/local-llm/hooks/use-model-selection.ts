import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	activateLocalLlmModel,
	inspectLocalLlmCatalogEntry,
	inspectLocalLlmModel,
	type LocalLlmCatalogEntry,
	type LocalLlmStatus,
} from "@/lib/api";
import type { LocalLlmSettings } from "@/lib/settings";
import type { DownloadRow } from "../download-events";
import { errorMessage } from "../format";
import { CUSTOM_SLOT_ID } from "../models-section";

/**
 * Which model the panel is focused on (a catalog entry or the Custom
 * slot), its GGUF inspection, and the saved context for it. Picking a
 * downloaded catalog entry activates it; errors go to `onError`.
 */
export function useModelSelection({
	local,
	status,
	catalog,
	downloads,
	onActivated,
	onError,
}: {
	local: LocalLlmSettings;
	status: LocalLlmStatus | undefined;
	catalog: LocalLlmCatalogEntry[];
	downloads: Record<string, DownloadRow>;
	onActivated: () => void;
	onError: (message: string) => void;
}) {
	// Catalog entry whose file is the saved model, if any.
	const activeEntryId = useMemo(
		() =>
			catalog.find((entry) =>
				Boolean(status?.model?.endsWith(`local-llm/models/${entry.files[0]}`)),
			)?.id,
		[catalog, status?.model],
	);

	// The Custom field echoes the saved path only when it isn't a
	// curated catalog file.
	const customPath = activeEntryId ? "" : local.model;
	const customInspectQuery = useQuery({
		queryKey: ["localLlmInspect", customPath] as const,
		queryFn: () => inspectLocalLlmModel(customPath),
		enabled: customPath.trim().length > 0,
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
	});
	const customInspect = customInspectQuery.data ?? null;
	const customOverrideKey = customPath ? `custom:${customPath}` : null;
	const customBasename = useMemo(() => {
		if (!customPath) return null;
		const tail = customPath.split("/").pop();
		return tail && tail.length > 0 ? tail : customPath;
	}, [customPath]);

	const [selectedId, setSelectedId] = useState<string | null>(null);
	const effectiveSelectedId = selectedId ?? activeEntryId ?? CUSTOM_SLOT_ID;
	const isCustomSelected = effectiveSelectedId === CUSTOM_SLOT_ID;
	const selectedEntry = isCustomSelected
		? null
		: (catalog.find((entry) => entry.id === effectiveSelectedId) ?? null);

	// Latest callbacks without re-running the activation effect.
	const callbacks = useRef({ onActivated, onError });
	callbacks.current = { onActivated, onError };

	// Selection = activation, but ONLY for entries the user explicitly
	// picked — never for the default preview, which would silently
	// replace a custom path.
	useEffect(() => {
		if (!selectedId || selectedId === CUSTOM_SLOT_ID) return;
		if (selectedId === activeEntryId) return;
		if (downloads[selectedId]?.state !== "downloaded") return;
		activateLocalLlmModel(selectedId)
			.catch((error) => callbacks.current.onError(errorMessage(error)))
			.finally(() => callbacks.current.onActivated());
	}, [selectedId, activeEntryId, downloads]);

	const selectedDownloaded =
		selectedEntry !== null &&
		downloads[selectedEntry.id]?.state === "downloaded";
	const catalogInspectQuery = useQuery({
		queryKey: ["localLlmCatalogInspect", selectedEntry?.id] as const,
		queryFn: () =>
			selectedEntry
				? inspectLocalLlmCatalogEntry(selectedEntry.id)
				: Promise.resolve(null),
		enabled: selectedDownloaded,
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
	});
	const catalogInspect = catalogInspectQuery.data ?? null;

	const overrides = local.contextOverrides;
	const contextTarget =
		isCustomSelected && customInspect && customOverrideKey
			? {
					id: customOverrideKey,
					inspect: customInspect,
					tokens:
						overrides?.[customOverrideKey] ??
						customInspect.defaultContextTokens,
				}
			: selectedEntry && catalogInspect
				? {
						id: selectedEntry.id,
						inspect: catalogInspect,
						tokens:
							overrides?.[selectedEntry.id] ??
							catalogInspect.defaultContextTokens,
					}
				: null;

	return {
		activeEntryId,
		customPath,
		customBasename,
		selectedEntry,
		isCustomSelected,
		setSelectedId,
		contextTarget,
	};
}
