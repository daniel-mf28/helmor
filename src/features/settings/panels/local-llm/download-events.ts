import type { LocalLlmDownloadEvent, LocalLlmDownloadStatus } from "@/lib/api";

export type DownloadRow = LocalLlmDownloadStatus & { bytesPerSec?: number };

// Snapshot wins only when existing row is still `not_downloaded` or snapshot reports `downloaded`.
export function isSnapshotMoreAdvanced(
	snap: LocalLlmDownloadStatus,
	existing: DownloadRow,
): boolean {
	if (existing.state === "not_downloaded" && snap.state !== "not_downloaded") {
		return true;
	}
	if (snap.state === "downloaded" && existing.state !== "downloaded") {
		return true;
	}
	return false;
}

export function applyDownloadEvent(
	prev: Record<string, DownloadRow>,
	event: LocalLlmDownloadEvent,
): Record<string, DownloadRow> {
	const current = prev[event.entryId];
	const carriedOptionalComplete = current?.optionalComplete ?? true;
	const next = { ...prev };
	switch (event.kind) {
		case "started":
			next[event.entryId] = {
				entryId: event.entryId,
				state: "downloading",
				downloaded: current?.downloaded ?? 0,
				total: event.total,
				optionalComplete: carriedOptionalComplete,
				bytesPerSec: 0,
			};
			break;
		case "progress":
			next[event.entryId] = {
				entryId: event.entryId,
				state: "downloading",
				downloaded: event.downloaded,
				total: event.total,
				optionalComplete: carriedOptionalComplete,
				// Keep the last non-zero rate so a momentary 0 (HF
				// rate-limit window, brief stall) doesn't blank the
				// "X MB/s" readout. A genuinely stuck download surfaces
				// through the `failed` event (chunk-read timeout in the
				// worker) — until then we'd rather show stale speed
				// than make the row look frozen mid-download.
				bytesPerSec:
					event.bytesPerSec > 0
						? event.bytesPerSec
						: (current?.bytesPerSec ?? 0),
			};
			break;
		case "paused":
			next[event.entryId] = {
				entryId: event.entryId,
				state: "paused",
				downloaded: event.downloaded,
				total: event.total,
				optionalComplete: carriedOptionalComplete,
				bytesPerSec: 0,
			};
			break;
		case "cancelled":
			next[event.entryId] = {
				entryId: event.entryId,
				state: "not_downloaded",
				downloaded: 0,
				total: event.total,
				optionalComplete: true,
				bytesPerSec: 0,
			};
			break;
		case "completed":
			next[event.entryId] = {
				entryId: event.entryId,
				state: "downloaded",
				downloaded: event.downloaded,
				total: event.downloaded,
				optionalComplete: event.optionalComplete,
				bytesPerSec: 0,
			};
			break;
		case "failed":
			next[event.entryId] = {
				entryId: event.entryId,
				state: "failed",
				downloaded: current?.downloaded ?? 0,
				total: current?.total ?? 0,
				optionalComplete: carriedOptionalComplete,
				error: event.error,
				bytesPerSec: 0,
			};
			break;
	}
	return next;
}
