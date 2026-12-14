import { useQuery } from "@tanstack/react-query";
import { Channel } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import {
	detectLocalLlmHardware,
	getLocalLlmStatus,
	type LocalLlmDownloadEvent,
	listLocalLlmCatalog,
	listLocalLlmDiscoveredModels,
	subscribeLocalLlmDownloads,
} from "@/lib/api";
import {
	applyDownloadEvent,
	type DownloadRow,
	isSnapshotMoreAdvanced,
} from "../download-events";

export const LOCAL_LLM_STATUS_KEY = ["localLlmStatus"] as const;
const LOCAL_LLM_CATALOG_KEY = ["localLlmCatalog"] as const;
const LOCAL_LLM_HARDWARE_KEY = ["localLlmHardware"] as const;

/** Everything the panel reads: runtime status (polled), catalog,
 *  discovered files, hardware, and live download progress. */
export function useLocalLlmData() {
	const statusQuery = useQuery({
		queryKey: LOCAL_LLM_STATUS_KEY,
		queryFn: getLocalLlmStatus,
		// Poll always so startup errors / sleep / wake show as they happen.
		refetchInterval: 2000,
	});
	const catalogQuery = useQuery({
		queryKey: LOCAL_LLM_CATALOG_KEY,
		queryFn: listLocalLlmCatalog,
		staleTime: Number.POSITIVE_INFINITY,
	});
	const discoveredQuery = useQuery({
		queryKey: ["localLlmDiscovered"] as const,
		queryFn: listLocalLlmDiscoveredModels,
		staleTime: 0,
	});
	const hardwareQuery = useQuery({
		queryKey: LOCAL_LLM_HARDWARE_KEY,
		queryFn: detectLocalLlmHardware,
		staleTime: Number.POSITIVE_INFINITY,
	});
	// Catalog is shared with Voice Pilot — only chat brains here. `kind`
	// is optional on legacy entries; anything without one is an LLM.
	const catalog = useMemo(
		() =>
			(catalogQuery.data ?? []).filter(
				(entry) => (entry.kind ?? "llm") === "llm",
			),
		[catalogQuery.data],
	);

	// Per-entry download state, patched by the streaming Channel.
	const [downloads, setDownloads] = useState<Record<string, DownloadRow>>({});
	useEffect(() => {
		const channel = new Channel<LocalLlmDownloadEvent>();
		let mounted = true;
		channel.onmessage = (event) => {
			if (!mounted) return;
			setDownloads((prev) => applyDownloadEvent(prev, event));
		};
		void subscribeLocalLlmDownloads(channel).then((snapshot) => {
			if (!mounted) return;
			// Merge — channel event may beat IPC reply; prefer the more-advanced row.
			setDownloads((prev) => {
				const next: Record<string, DownloadRow> = { ...prev };
				for (const row of snapshot) {
					const existing = next[row.entryId];
					if (!existing || isSnapshotMoreAdvanced(row, existing)) {
						next[row.entryId] = row;
					}
				}
				return next;
			});
		});
		return () => {
			mounted = false;
		};
	}, []);

	return {
		status: statusQuery.data,
		catalog,
		catalogLoading: catalogQuery.isLoading,
		discovered: discoveredQuery.data ?? [],
		recommendedEntryId: hardwareQuery.data?.recommendedEntryId ?? null,
		downloads,
	};
}
