// Pure provider-config domain types, shared across all three agent families.

export type ProviderFamily = "claude" | "codex";

export const DEFAULT_CODEX_MODEL_IDS = [
	"gpt-6.2-sol",
	"gpt-6.3-astra",
	"gpt-6.1-terra",
	"gpt-6-luna",
] as const;

export const DEFAULT_CLAUDE_MODEL_IDS = [
	"claude-fable-5-2[1m]",
	"claude-opus-5-5[1m]",
	"claude-sonnet-5-5[1m]",
	"sonnet",
	"haiku",
] as const;

/**
 * Picker entries retired because a newer same-family model replaced them,
 * mapped to that successor. Retired = no longer advertised, NOT unresolvable:
 * sessions already pinned to one keep running on it. Used only to carry
 * picker visibility and stale defaults forward. MUST stay in sync with
 * `src-tauri/src/agents/catalog/successors.rs`.
 */
export const RETIRED_MODEL_SUCCESSORS: Readonly<Record<string, string>> = {
	"claude-fable-5[1m]": "claude-fable-5-2[1m]",
	"claude-opus-5[1m]": "claude-opus-5-5[1m]",
	"claude-opus-4-8[1m]": "claude-opus-5-5[1m]",
	"claude-opus-4-7[1m]": "claude-opus-5-5[1m]",
	"claude-opus-4-6[1m]": "claude-opus-5-5[1m]",
	"gpt-6-sol": "gpt-6.2-sol",
	"gpt-5.6-sol": "gpt-6.2-sol",
	"gpt-6-astra": "gpt-6.3-astra",
	"gpt-5.6-terra": "gpt-6.1-terra",
	"gpt-5.6-luna": "gpt-6-luna",
};

export function retiredModelSuccessor(
	modelId: string | null | undefined,
): string | null {
	if (!modelId) return null;
	return Object.hasOwn(RETIRED_MODEL_SUCCESSORS, modelId)
		? RETIRED_MODEL_SUCCESSORS[modelId]
		: null;
}

/** Count each retired id in a stored enabled list as its successor (order
 *  kept, duplicates dropped). The stored list is rewritten only when the
 *  user next toggles a model. */
export function expandRetiredEnabledIds(enabled: readonly string[]): string[] {
	const out: string[] = [];
	for (const id of enabled) {
		const next = retiredModelSuccessor(id) ?? id;
		if (!out.includes(next)) out.push(next);
	}
	return out;
}

export type CustomProviderModel = {
	slug: string;
	label: string;
	/** Non-empty ⟺ the composer shows an effort switch. */
	effortLevels?: string[];
};

export type ApiStyle = "chat" | "responses";

export type CustomProvider = {
	/** For Claude presets this IS the preset key (keeps the model id stable). */
	id: string;
	name: string;
	/** Set → built-in preset (base URL / style pinned). Undefined → manual. */
	presetKey?: string;
	baseUrl: string;
	apiKey: string;
	/** Wire protocol / API style. Claude:
	 *  "anthropic" (default) | "vertex". Interpreted by the family's backend. */
	apiStyle?: string;
	/** Vertex-type Claude providers (`apiStyle === "vertex"`) only. */
	vertexProjectId?: string;
	/** CLOUD_ML_REGION; empty → "global". */
	vertexRegion?: string;
	/** "token" (default — `apiKey` holds the gateway token) | "keychain".
	 *  Keychain item names are fixed: service `helmor-anthropic-auth-token`,
	 *  account = provider id. */
	vertexAuthMode?: string;
	headers?: Record<string, string>;
	models: CustomProviderModel[];
	/** Codex: per-provider enabled models (`null` = all). Merged families: unused. */
	enabledModelIds: string[] | null;
};

// `null` enabled → every available id.
export function resolveEnabled(
	enabled: string[] | null,
	available: readonly { slug: string }[],
): string[] {
	return enabled ?? available.map((m) => m.slug);
}

export function resolveOfficialEnabled(
	family: "claude" | "codex",
	enabled: string[] | null,
	available: readonly { slug: string }[],
): string[] {
	if (enabled !== null) {
		return resolveEnabled(expandRetiredEnabledIds(enabled), available);
	}

	const defaultIds =
		family === "codex" ? DEFAULT_CODEX_MODEL_IDS : DEFAULT_CLAUDE_MODEL_IDS;
	const customPrefix = family === "codex" ? "codex:" : "claude-custom|";

	return available
		.filter(
			(model) =>
				defaultIds.some((id) => id === model.slug) ||
				model.slug.startsWith(customPrefix),
		)
		.map((model) => model.slug);
}

export function toggleEnabled(
	enabled: string[] | null,
	available: readonly { slug: string }[],
	id: string,
): string[] {
	const base = resolveEnabled(enabled, available);
	return base.includes(id) ? base.filter((v) => v !== id) : [...base, id];
}
