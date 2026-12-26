const GB = 1024 ** 3;
const MB = 1024 ** 2;

/** "1.8 GB", "24 GB", "320 MB". One decimal only below 10 GB, where it
 *  still carries information. */
export function formatBytes(bytes: number): string {
	if (bytes >= 10 * GB) return `${Math.round(bytes / GB)} GB`;
	if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
	return `${Math.round(bytes / MB)} MB`;
}

/** Compact time-until for a limit reset: "48m", "2h 10m", "3d 4h".
 *  Returns null once the moment has passed. */
export function formatTimeUntil(
	unixSeconds: number,
	nowMs: number,
): string | null {
	const minutes = Math.round((unixSeconds * 1000 - nowMs) / 60_000);
	if (minutes <= 0) return null;
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) {
		const rest = minutes % 60;
		return rest ? `${hours}h ${rest}m` : `${hours}h`;
	}
	const days = Math.floor(hours / 24);
	const restHours = hours % 24;
	return restHours ? `${days}d ${restHours}h` : `${days}d`;
}

/** Use the displayed percentage so the label and bar cross thresholds together. */
export function planLimitTone(left: number) {
	if (left <= 20) return "danger";
	if (left <= 50) return "warning";
	return "default";
}
