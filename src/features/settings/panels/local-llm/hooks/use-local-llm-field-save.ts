import { useCallback, useRef, useState } from "react";
import { type LocalLlmSettingsPatch, updateLocalLlmSettings } from "@/lib/api";
import {
	type LocalLlmSettings,
	normalizeLocalLlmSettings,
	useSettings,
} from "@/lib/settings";
import { errorMessage } from "../format";

export type LocalLlmField = keyof LocalLlmSettingsPatch;

export type FieldSaveFailure = { field: LocalLlmField; message: string };

/**
 * Save one Local LLM toggle at a time through the backend's field-level
 * command. While a save is in flight the control shows what the user
 * picked; the backend's canonical copy (with its revision) replaces it
 * when the save returns.
 *
 * Ordering: each backend call runs on its own worker thread, so two saves
 * of the same field in flight together could COMMIT in reverse order and
 * the older click would get the higher revision. So per field, saves run
 * one after another (a chain), and a click superseded before its turn is
 * never sent — the backend's last commit is always the last click.
 * Canonical copies are adopted only if their revision is newer than the
 * one held. A failed save drops the optimistic value and reports why.
 */
export function useLocalLlmFieldSave(saved: LocalLlmSettings) {
	const { acceptLocalLlmSettings } = useSettings();
	const [pending, setPending] = useState<Partial<LocalLlmSettings>>({});
	const [failure, setFailure] = useState<FieldSaveFailure | null>(null);
	const latest = useRef<Partial<Record<LocalLlmField, number>>>({});
	const chains = useRef<Partial<Record<LocalLlmField, Promise<boolean>>>>({});

	const save = useCallback(
		<K extends LocalLlmField>(
			field: K,
			value: LocalLlmSettings[K],
		): Promise<boolean> => {
			const request = (latest.current[field] ?? 0) + 1;
			latest.current[field] = request;
			const isLatest = () => latest.current[field] === request;
			setPending((current) => ({ ...current, [field]: value }));
			setFailure(null);
			const send = async (): Promise<boolean> => {
				// A newer click on this field is queued behind us: skip.
				if (!isLatest()) return true;
				try {
					const canonical = await updateLocalLlmSettings({ [field]: value });
					acceptLocalLlmSettings?.(normalizeLocalLlmSettings(canonical));
					return true;
				} catch (error) {
					if (isLatest()) setFailure({ field, message: errorMessage(error) });
					return false;
				} finally {
					if (isLatest()) {
						setPending((current) => {
							const next = { ...current };
							delete next[field];
							return next;
						});
					}
				}
			};
			const previous = chains.current[field] ?? Promise.resolve(true);
			const next = previous.then(send, send);
			chains.current[field] = next;
			return next;
		},
		[acceptLocalLlmSettings],
	);

	return {
		values: { ...saved, ...pending } as LocalLlmSettings,
		saving: Object.keys(pending) as LocalLlmField[],
		save,
		failure,
		clearFailure: () => setFailure(null),
	};
}
