import type { Provider, ProviderModelInfo } from "./session-manager.js";

const FULL_CLAUDE_EFFORT_LEVELS = [
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
] as const;
// Codex tiers as advertised by `codex debug models` (0.177.4). The extra
// `persistent` tier GPT-6.3 Astra also lists (a 24-hour turn budget) is
// deliberately NOT exposed yet.
const CODEX_ULTRA_EFFORT_LEVELS = [
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
	"ultra",
] as const;
const CODEX_MAX_EFFORT_LEVELS = [
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
] as const;
const LEGACY_CODEX_EFFORT_LEVELS = ["low", "medium", "high", "xhigh"] as const;

// NOTE: the Claude/Codex sections here MUST stay in sync with the Rust
// catalog in `src-tauri/src/agents/catalog.rs` (`official_claude_section` /
// `codex_section`) — that Rust list is what drives the model picker via the
// `list_agent_model_sections` command; this one feeds `listModels`.
//
// Capability metadata (effort levels, fast mode) is taken from the bundled
// CLIs themselves: Claude via the SDK's `supportedModels()` against
// claude-code 2.1.346, Codex via `codex debug models` from 0.177.4.
const MODEL_CATALOG: Record<Provider, readonly ProviderModelInfo[]> = {
	claude: [
		// Fable 5.2 leads the Claude list as the most capable pick, but the
		// cross-provider app default is selected separately by
		// `useEnsureDefaultModel`. Requires claude-code >= 2.1.346, which also
		// reports fast mode for it. Replaces Fable 5.
		{
			id: "claude-fable-5-2[1m]",
			label: "Fable 5.2 1M",
			cliModel: "claude-fable-5-2[1m]",
			effortLevels: FULL_CLAUDE_EFFORT_LEVELS,
			supportsFastMode: true,
		},
		// Pinned to the explicit `claude-opus-5-5[1m]` wire id — the `[1m]`
		// suffix selects the 1M-context variant, matching the label. We do NOT
		// use the CLI's `default` sentinel: it resolves to whatever the bundled
		// claude-code decides is "default" (non-deterministic across CLI bumps),
		// whereas a pinned id is stable. Replaces Opus 5 and Opus 4.6–4.8.
		{
			id: "claude-opus-5-5[1m]",
			label: "Opus 5.5 1M",
			cliModel: "claude-opus-5-5[1m]",
			effortLevels: FULL_CLAUDE_EFFORT_LEVELS,
			supportsFastMode: true,
		},
		// Pinned Sonnet 5.5 (native 1M context). No fast mode (the CLI does
		// not report it for Sonnet). Requires claude-code >= 2.1.284.
		{
			id: "claude-sonnet-5-5[1m]",
			label: "Sonnet 5.5 1M",
			cliModel: "claude-sonnet-5-5[1m]",
			effortLevels: FULL_CLAUDE_EFFORT_LEVELS,
		},
		// CLI alias; resolves to Sonnet 5.5 with all five effort levels.
		{
			id: "sonnet",
			label: "Sonnet",
			cliModel: "sonnet",
			effortLevels: FULL_CLAUDE_EFFORT_LEVELS,
		},
		// CLI alias; claude-code 2.1.346 resolves it to Haiku 5.5, which
		// (unlike Haiku 4.5) supports all five effort levels.
		{
			id: "haiku",
			label: "Haiku",
			cliModel: "haiku",
			effortLevels: FULL_CLAUDE_EFFORT_LEVELS,
		},
	],
	codex: [
		// Ordered by the upstream catalog priority (0.177.4).
		{
			// Replaces GPT-6 Sol and GPT-5.6 Sol.
			id: "gpt-6.2-sol",
			label: "GPT-6.2 Sol",
			cliModel: "gpt-6.2-sol",
			effortLevels: CODEX_ULTRA_EFFORT_LEVELS,
			supportsFastMode: true,
		},
		{
			// Replaces GPT-6 Astra.
			id: "gpt-6.3-astra",
			label: "GPT-6.3 Astra",
			cliModel: "gpt-6.3-astra",
			effortLevels: CODEX_ULTRA_EFFORT_LEVELS,
			supportsFastMode: true,
		},
		{
			// Replaces GPT-5.6 Terra.
			id: "gpt-6.1-terra",
			label: "GPT-6.1 Terra",
			cliModel: "gpt-6.1-terra",
			effortLevels: CODEX_ULTRA_EFFORT_LEVELS,
			supportsFastMode: true,
		},
		{
			// Newest Luna; replaces GPT-5.6 Luna. No `ultra` tier.
			id: "gpt-6-luna",
			label: "GPT-6 Luna",
			cliModel: "gpt-6-luna",
			effortLevels: CODEX_MAX_EFFORT_LEVELS,
			supportsFastMode: true,
		},
		// No verified same-family successor: kept (off by default).
		{
			id: "gpt-5.5",
			label: "GPT-5.5",
			cliModel: "gpt-5.5",
			effortLevels: LEGACY_CODEX_EFFORT_LEVELS,
			supportsFastMode: true,
		},
		{
			id: "gpt-5.4",
			label: "GPT-5.4",
			cliModel: "gpt-5.4",
			effortLevels: LEGACY_CODEX_EFFORT_LEVELS,
			supportsFastMode: true,
		},
		{
			id: "gpt-5.4-mini",
			label: "GPT-5.4 Mini",
			cliModel: "gpt-5.4-mini",
			effortLevels: LEGACY_CODEX_EFFORT_LEVELS,
			supportsFastMode: true,
		},
	],
};

// Retired from the picker because a newer same-family model replaced them,
// but still resolvable by the bundled CLIs. Sessions already pinned to one
// keep running on it unchanged, so its fast-mode capability must still be
// honoured. Never returned by `listProviderModels`.
const RETIRED_FAST_MODE_MODEL_IDS: Record<Provider, readonly string[]> = {
	claude: ["claude-opus-5[1m]", "claude-opus-4-8[1m]"],
	codex: [
		"gpt-6-sol",
		"gpt-6-astra",
		"gpt-5.6-sol",
		"gpt-5.6-terra",
		"gpt-5.6-luna",
	],
};

export function listProviderModels(provider: Provider): ProviderModelInfo[] {
	return MODEL_CATALOG[provider].map((model) => ({ ...model }));
}

export function modelSupportsFastMode(
	provider: Provider,
	modelId: string | undefined | null,
): boolean {
	if (!modelId) return false;
	return (
		MODEL_CATALOG[provider].some(
			(model) => model.id === modelId && model.supportsFastMode === true,
		) || RETIRED_FAST_MODE_MODEL_IDS[provider].includes(modelId)
	);
}

// Lightweight background tasks (e.g. title generation) use the efficient,
// high-volume Luna model.
export function pickFastestCodexModel(): string {
	return (
		MODEL_CATALOG.codex.find((model) => model.id === "gpt-6-luna")?.cliModel ??
		"gpt-6-luna"
	);
}
