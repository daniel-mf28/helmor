// Local LLM on/off shortcut: flips `enabled` through the backend's
// field-level command (which also starts / stops the model server),
// adopts the canonical copy it returns, and says what happened.
import { useCallback, useRef } from "react";
import { toast } from "sonner";
import { updateLocalLlmSettings } from "@/lib/api";
import { formatSource, translateSource } from "@/lib/i18n";
import { normalizeLocalLlmSettings, useSettings } from "@/lib/settings";

export function useToggleLocalLlm(): () => Promise<void> {
	const { settings, acceptLocalLlmSettings } = useSettings();
	const enabled = settings.localLlm.enabled;
	const inFlight = useRef(false);

	return useCallback(async () => {
		// A held key repeats: one toggle at a time, from the saved value.
		if (inFlight.current) return;
		inFlight.current = true;
		const next = !enabled;
		try {
			const canonical = normalizeLocalLlmSettings(
				await updateLocalLlmSettings({ enabled: next }),
			);
			acceptLocalLlmSettings?.(canonical);
			toast.success(
				translateSource(
					canonical.enabled ? "localLlmToggledOn" : "localLlmToggledOff",
				),
			);
		} catch (error) {
			toast.error(
				formatSource("localLlmToggleFailed", {
					error: error instanceof Error ? error.message : String(error),
				}),
			);
		} finally {
			inFlight.current = false;
		}
	}, [enabled, acceptLocalLlmSettings]);
}
