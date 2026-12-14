export const GB = 1_073_741_824; // 1024 ** 3

export function gbNumber(bytes: number): string {
	return (bytes / GB).toFixed(1);
}

export function formatContext(tokens: number): string {
	if (tokens >= 1_048_576) {
		return `${Math.round(tokens / 1_048_576)}M`;
	}
	return `${Math.round(tokens / 1024)}K`;
}

export function formatBytes(n: number): string {
	if (n >= 1_000_000_000) {
		return `${(n / 1_000_000_000).toFixed(1)} GB`;
	}
	if (n >= 1_000_000) {
		return `${(n / 1_000_000).toFixed(0)} MB`;
	}
	if (n >= 1_000) {
		return `${(n / 1_000).toFixed(0)} KB`;
	}
	return `${Math.round(n)} B`;
}

export function formatEta(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds <= 0) return "";
	if (seconds < 90) return `${Math.ceil(seconds)}s`;
	const minutes = Math.ceil(seconds / 60);
	if (minutes < 90) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	const rem = minutes % 60;
	return rem === 0 ? `${hours}h` : `${hours}h${rem}m`;
}

export function errorMessage(error: unknown): string {
	if (error instanceof Error) return error.message;
	if (typeof error === "string") return error;
	if (error && typeof error === "object" && "message" in error) {
		return String((error as { message: unknown }).message);
	}
	return String(error);
}
