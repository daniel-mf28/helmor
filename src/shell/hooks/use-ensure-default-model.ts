import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import type { AgentModelOption, AgentModelSection } from "@/lib/api";
import { retiredModelSuccessor } from "@/lib/provider-config";
import { agentModelSectionsQueryOptions } from "@/lib/query-client";
import { type AppSettings, type ModelRef, useSettings } from "@/lib/settings";
import { isQuickPanelWindow } from "@/lib/window-role";
import { findModelOption, isLocalModelId } from "@/lib/workspace-helpers";

/** A saved local pick is never repaired away: Local being off or missing
 *  from the catalog must not silently swap it for a cloud model. The send
 *  then fails with "local model unavailable" instead. */
function isLocalPick(ref: ModelRef | null | undefined) {
	return isLocalModelId(ref?.modelId);
}

/** The listed successor of a pick whose model was retired from the picker
 *  (e.g. GPT-6 Sol → GPT-6.2 Sol), or null when there is none listed. */
function listedSuccessor(
	sections: AgentModelSection[],
	ref: ModelRef | null | undefined,
): AgentModelOption | null {
	const successorId = retiredModelSuccessor(ref?.modelId);
	return successorId ? findModelOption(sections, successorId) : null;
}

function toRef(option: AgentModelOption): ModelRef {
	return { provider: option.provider, modelId: option.id };
}

function isModelCatalogSettled(sections: AgentModelSection[]) {
	// Don't require any specific provider: users can hide a provider entirely.
	if (sections.length === 0) return false;
	return sections.every((section) => (section.status ?? "ready") !== "error");
}

/**
 * Invariant: once the model catalog has settled, every stored model id must
 * point to a model that still exists. A pick whose model was retired in
 * favour of a same-family successor moves to that successor when it is
 * listed; otherwise `defaultModel` is repaired to a sensible default and
 * stale `review`/`pr` picks are unset so they fall back to the default.
 * Picks that still list are never touched.
 */
export function useEnsureDefaultModel() {
	const { settings, isLoaded, updateSettings } = useSettings();
	const modelSectionsQuery = useQuery(agentModelSectionsQueryOptions());
	const sections = modelSectionsQuery.data;

	useEffect(() => {
		// Settings self-repair runs from one window only to avoid racing
		// concurrent `updateSettings` patches across webviews.
		if (isQuickPanelWindow) return;
		if (!isLoaded) return;
		if (!sections || sections.length === 0) return;
		const settled = isModelCatalogSettled(sections);
		const allOptions = sections.flatMap((s) => s.options);
		const patch: Partial<AppSettings> = {};

		// Unset stale review/pr picks (non-null but gone from the catalog) so
		// they fall back to the default. Only act once settled, so we don't
		// confuse "delisted" with "still loading".
		if (settled) {
			if (
				settings.reviewModel &&
				!isLocalPick(settings.reviewModel) &&
				!findModelOption(sections, settings.reviewModel.modelId)
			) {
				const successor = listedSuccessor(sections, settings.reviewModel);
				patch.reviewModel = successor ? toRef(successor) : null;
			}
			if (
				settings.prModel &&
				!isLocalPick(settings.prModel) &&
				!findModelOption(sections, settings.prModel.modelId)
			) {
				const successor = listedSuccessor(sections, settings.prModel);
				patch.prModel = successor ? toRef(successor) : null;
			}
		}

		const defaultOption = settings.defaultModel
			? findModelOption(sections, settings.defaultModel.modelId)
			: null;

		// Repair the default when it's never been set, or was set but is now
		// definitively gone (wait for every provider to settle first).
		if (
			!isLocalPick(settings.defaultModel) &&
			!defaultOption &&
			(settled || !settings.defaultModel)
		) {
			// A default on a retired model moves to its listed successor first.
			// Otherwise GPT-6.2 Sol (successor of the former GPT-5.6 Sol default)
			// is the recommended cross-provider default, with Opus 5.5 as the
			// fallback when Codex is unavailable or fully disabled.
			const claudeOptions =
				sections.find((s) => s.id === "claude")?.options ?? [];
			const pickOption =
				listedSuccessor(sections, settings.defaultModel) ??
				allOptions.find((o) => o.id === "gpt-6.2-sol") ??
				claudeOptions.find((o) => o.id === "claude-opus-5-5[1m]") ??
				claudeOptions[0] ??
				allOptions[0] ??
				null;
			if (pickOption) {
				const pick = toRef(pickOption);
				patch.defaultModel = pick;
				// Materialize null review/pr fields alongside the default so a
				// fresh install doesn't depend on the next cold-start migration.
				if (settings.reviewModel === null) patch.reviewModel = pick;
				if (settings.prModel === null) patch.prModel = pick;
				if (settings.reviewEffort === null) {
					patch.reviewEffort = settings.defaultEffort;
				}
				if (settings.prEffort === null) patch.prEffort = settings.defaultEffort;
				if (settings.reviewFastMode === null) {
					patch.reviewFastMode = settings.defaultFastMode;
				}
				if (settings.prFastMode === null) {
					patch.prFastMode = settings.defaultFastMode;
				}
			}
		}

		if (Object.keys(patch).length > 0) updateSettings(patch);
	}, [
		isLoaded,
		sections,
		settings.defaultModel,
		settings.reviewModel,
		settings.prModel,
		settings.reviewEffort,
		settings.prEffort,
		settings.reviewFastMode,
		settings.prFastMode,
		settings.defaultEffort,
		settings.defaultFastMode,
		updateSettings,
	]);
}
