import type {
	AgentModelOption,
	AgentModelSection,
	WorkspaceSessionSummary,
} from "@/lib/api";
import { isLocalModelId, LOCAL_MODEL_ID } from "@/lib/workspace-helpers";

// Effort / fast-mode capabilities as reported by the bundled CLIs
// (claude-code 2.1.346 `supportedModels()`, codex 0.177.4 `debug models`).
const FULL_EFFORT = ["low", "medium", "high", "xhigh", "max"];
const ULTRA_EFFORT = [...FULL_EFFORT, "ultra"];

/**
 * Models no longer advertised in the picker but still resolvable by the CLI.
 * A session already pinned to one keeps it (with correct capabilities) in its
 * own composer picker, so existing chats never get silently migrated. The
 * retired → successor mapping lives in `RETIRED_MODEL_SUCCESSORS`
 * (`@/lib/provider-config`).
 */
const HIDDEN_MODELS: Record<string, AgentModelOption> = {
	"claude-fable-5[1m]": {
		id: "claude-fable-5[1m]",
		provider: "claude",
		label: "Fable 5 1M",
		cliModel: "claude-fable-5[1m]",
		effortLevels: FULL_EFFORT,
		supportsContextUsage: true,
	},
	"claude-opus-5[1m]": {
		id: "claude-opus-5[1m]",
		provider: "claude",
		label: "Opus 5 1M",
		cliModel: "claude-opus-5[1m]",
		effortLevels: FULL_EFFORT,
		supportsFastMode: true,
		supportsContextUsage: true,
	},
	"claude-opus-4-8[1m]": {
		id: "claude-opus-4-8[1m]",
		provider: "claude",
		label: "Opus 4.8 1M",
		cliModel: "claude-opus-4-8[1m]",
		effortLevels: FULL_EFFORT,
		supportsFastMode: true,
		supportsContextUsage: true,
	},
	"claude-opus-4-7[1m]": {
		id: "claude-opus-4-7[1m]",
		provider: "claude",
		label: "Opus 4.7 1M",
		cliModel: "claude-opus-4-7[1m]",
		effortLevels: FULL_EFFORT,
		supportsContextUsage: true,
	},
	"claude-opus-4-6[1m]": {
		id: "claude-opus-4-6[1m]",
		provider: "claude",
		label: "Opus 4.6 1M",
		cliModel: "claude-opus-4-6[1m]",
		effortLevels: ["low", "medium", "high", "max"],
		supportsContextUsage: true,
	},
	"gpt-6-sol": {
		id: "gpt-6-sol",
		provider: "codex",
		label: "GPT-6 Sol",
		cliModel: "gpt-6-sol",
		effortLevels: ULTRA_EFFORT,
		supportsFastMode: true,
		supportsContextUsage: true,
	},
	"gpt-6-astra": {
		id: "gpt-6-astra",
		provider: "codex",
		label: "GPT-6 Astra",
		cliModel: "gpt-6-astra",
		effortLevels: ULTRA_EFFORT,
		supportsFastMode: true,
		supportsContextUsage: true,
	},
	"gpt-5.6-sol": {
		id: "gpt-5.6-sol",
		provider: "codex",
		label: "GPT-5.6 Sol",
		cliModel: "gpt-5.6-sol",
		effortLevels: ULTRA_EFFORT,
		supportsFastMode: true,
		supportsContextUsage: true,
	},
	"gpt-5.6-terra": {
		id: "gpt-5.6-terra",
		provider: "codex",
		label: "GPT-5.6 Terra",
		cliModel: "gpt-5.6-terra",
		effortLevels: ULTRA_EFFORT,
		supportsFastMode: true,
		supportsContextUsage: true,
	},
	"gpt-5.6-luna": {
		id: "gpt-5.6-luna",
		provider: "codex",
		label: "GPT-5.6 Luna",
		cliModel: "gpt-5.6-luna",
		effortLevels: FULL_EFFORT,
		supportsFastMode: true,
		supportsContextUsage: true,
	},
	"gpt-5.5": {
		id: "gpt-5.5",
		provider: "codex",
		label: "GPT-5.5",
		cliModel: "gpt-5.5",
		effortLevels: ["low", "medium", "high", "xhigh"],
		supportsFastMode: true,
		supportsContextUsage: true,
	},
	"gpt-5.4": {
		id: "gpt-5.4",
		provider: "codex",
		label: "GPT-5.4",
		cliModel: "gpt-5.4",
		effortLevels: ["low", "medium", "high", "xhigh"],
		supportsFastMode: true,
		supportsContextUsage: true,
	},
	"gpt-5.4-mini": {
		id: "gpt-5.4-mini",
		provider: "codex",
		label: "GPT-5.4 Mini",
		cliModel: "gpt-5.4-mini",
		effortLevels: ["low", "medium", "high", "xhigh"],
		supportsFastMode: true,
		supportsContextUsage: true,
	},
};

export function includePinnedHiddenModel(
	sections: AgentModelSection[],
	session: Pick<WorkspaceSessionSummary, "agentType" | "model"> | null,
): AgentModelSection[] {
	if (!session?.agentType || !session.model) return sections;
	const hiddenModel = HIDDEN_MODELS[session.model];
	if (!hiddenModel || hiddenModel.provider !== session.agentType)
		return sections;
	if (
		sections.some((section) =>
			section.options.some((o) => o.id === session.model),
		)
	) {
		return sections;
	}

	const sectionIndex = sections.findIndex(
		(section) => section.id === hiddenModel.provider,
	);
	if (sectionIndex === -1) {
		return [
			...sections,
			{
				id: hiddenModel.provider,
				label: hiddenModel.provider === "codex" ? "Codex" : "Claude Code",
				status: "ready",
				options: [hiddenModel],
			},
		];
	}

	return sections.map((section, index) =>
		index === sectionIndex
			? { ...section, options: [...section.options, hiddenModel] }
			: section,
	);
}

/** Placeholder for the on-device model when the catalog doesn't list it. */
const PINNED_LOCAL_MODEL: AgentModelOption = {
	id: LOCAL_MODEL_ID,
	provider: "claude",
	label: "Local model",
	cliModel: LOCAL_MODEL_ID,
	providerKey: "local",
	effortLevels: [],
	supportsFastMode: false,
	supportsContextUsage: true,
};

/**
 * The backend lists the local model only while Local LLM is on with a model
 * selected. A session pinned to it, or a composer pick of it, must keep that
 * option whatever happens (turned off, model removed, catalog loading):
 * otherwise the picker silently falls back to a cloud default and the next
 * send leaves the machine. The backend reports "local model unavailable" at
 * send time instead.
 */
export function includeLocalModel(
	sections: AgentModelSection[],
	session: Pick<WorkspaceSessionSummary, "model"> | null,
	selection?: { modelId: string } | null,
): AgentModelSection[] {
	const wantedId = [session?.model, selection?.modelId].find(isLocalModelId);
	if (!wantedId) return sections;
	if (
		sections.some((section) =>
			section.options.some((option) => option.id === wantedId),
		)
	) {
		return sections;
	}
	return [
		...sections,
		{
			id: "local",
			label: "On this Mac",
			status: "ready",
			options: [{ ...PINNED_LOCAL_MODEL, id: wantedId }],
		},
	];
}
