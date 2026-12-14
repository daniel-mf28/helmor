import { useEffect, useState } from "react";
import {
	getLocalLlmReadingProgress,
	type LocalLlmReadingProgress,
	type ThreadMessageLike,
} from "@/lib/api";
import { useI18n } from "@/lib/i18n";

/** Poll spacing; the backend refreshes its reading every 1.5 s. */
const POLL_MS = 1500;

/** True while the newest user message has no reply content after it. */
export function isAwaitingFirstOutput(
	messages: readonly ThreadMessageLike[],
): boolean {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message.role === "user") return true;
		if (message.role === "assistant" && message.content.length > 0) {
			return false;
		}
	}
	return true;
}

/**
 * What a local-model turn is doing before its first output ("Reading
 * conversation… 42%"), so a long silent prompt read looks like work, not
 * a hang. Polls only while `active`; renders nothing for cloud turns (the
 * backend answers `null`) and disappears once output starts or the turn
 * ends (the parent stops rendering it).
 */
export function LocalReadingStatus({
	sessionId,
	active,
}: {
	sessionId: string;
	active: boolean;
}) {
	const progress = useReadingProgress(sessionId, active);
	const { t, f } = useI18n();
	if (!active || !progress) return null;
	const label = readingLabel(progress, t, f);
	return (
		<span
			data-testid="local-reading-status"
			className="truncate text-muted-foreground"
		>
			· {label}
		</span>
	);
}

function useReadingProgress(
	sessionId: string,
	active: boolean,
): LocalLlmReadingProgress | null {
	const [progress, setProgress] = useState<LocalLlmReadingProgress | null>(
		null,
	);
	useEffect(() => {
		setProgress(null);
		if (!active) return;
		let cancelled = false;
		const poll = () => {
			getLocalLlmReadingProgress(sessionId)
				.then((next) => {
					if (!cancelled) setProgress(next);
				})
				.catch(() => {
					if (!cancelled) setProgress(null);
				});
		};
		poll();
		const id = window.setInterval(poll, POLL_MS);
		return () => {
			cancelled = true;
			window.clearInterval(id);
		};
	}, [sessionId, active]);
	return progress;
}

function readingLabel(
	progress: LocalLlmReadingProgress,
	t: (key: string) => string,
	f: (key: string, values: Record<string, string>) => string,
): string {
	if (progress.stage === "loading") return t("localLlmReadingLoading");
	if (progress.stage === "restoring") return t("localLlmReadingRestoring");
	const { read, total } = progress;
	if (total && total > read) {
		const percent = Math.min(99, Math.floor((read / total) * 100));
		return f("localLlmReadingPercent", { percent: String(percent) });
	}
	return f("localLlmReadingTokens", { tokens: read.toLocaleString() });
}
