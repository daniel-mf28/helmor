import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { createHelmorQueryClient, helmorQueryKeys } from "@/lib/query-client";
import type { AppSettings } from "@/lib/settings";
import { DEFAULT_SETTINGS, SettingsContext } from "@/lib/settings";
import { useEnsureDefaultModel } from "./use-ensure-default-model";

function renderUseEnsureDefaultModel(args: {
	defaultModelId: string | null;
	sections: Array<{
		id: "claude" | "codex";
		label: string;
		status?: "ready" | "unavailable" | "error";
		options: Array<{
			id: string;
			provider: "claude" | "codex";
			label: string;
			cliModel: string;
		}>;
	}>;
	settingsOverrides?: Partial<AppSettings>;
}) {
	const queryClient = createHelmorQueryClient();
	queryClient.setQueryData(helmorQueryKeys.agentModelSections, args.sections);
	const updateSettings = vi.fn();

	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={queryClient}>
			<SettingsContext.Provider
				value={{
					settings: {
						...DEFAULT_SETTINGS,
						defaultModel: args.defaultModelId
							? { provider: null, modelId: args.defaultModelId }
							: null,
						...args.settingsOverrides,
					},
					isLoaded: true,
					updateSettings,
				}}
			>
				{children}
			</SettingsContext.Provider>
		</QueryClientProvider>
	);

	renderHook(() => useEnsureDefaultModel(), { wrapper });
	return { updateSettings };
}

describe("useEnsureDefaultModel", () => {
	it("repairs an invalid saved model once the catalog is settled", () => {
		const { updateSettings } = renderUseEnsureDefaultModel({
			defaultModelId: "gpt-legacy",
			sections: [
				{
					id: "claude",
					label: "Claude Code",
					status: "ready",
					options: [
						{
							id: "opus-1m",
							provider: "claude",
							label: "Opus",
							cliModel: "opus-1m",
						},
					],
				},
				{
					id: "codex",
					label: "Codex",
					status: "unavailable",
					options: [],
				},
			],
		});

		// Materializes review/pr fields alongside the default so a fresh
		// install doesn't depend on the next cold-start migration.
		const opus = { provider: "claude", modelId: "opus-1m" };
		expect(updateSettings).toHaveBeenCalledWith({
			defaultModel: opus,
			reviewModel: opus,
			prModel: opus,
			reviewEffort: DEFAULT_SETTINGS.defaultEffort,
			prEffort: DEFAULT_SETTINGS.defaultEffort,
			reviewFastMode: DEFAULT_SETTINGS.defaultFastMode,
			prFastMode: DEFAULT_SETTINGS.defaultFastMode,
		});
	});

	it("preserves existing non-null review/pr overrides when materializing", () => {
		const { updateSettings } = renderUseEnsureDefaultModel({
			defaultModelId: "gpt-legacy",
			sections: [
				{
					id: "claude",
					label: "Claude Code",
					status: "ready",
					options: [
						{
							id: "opus-1m",
							provider: "claude",
							label: "Opus",
							cliModel: "opus-1m",
						},
					],
				},
				{ id: "codex", label: "Codex", status: "unavailable", options: [] },
			],
			settingsOverrides: {
				reviewModel: { provider: "claude", modelId: "opus-1m" },
				reviewEffort: "low",
				prFastMode: true,
			},
		});

		expect(updateSettings).toHaveBeenCalledWith({
			defaultModel: { provider: "claude", modelId: "opus-1m" },
			// reviewModel / reviewEffort / prFastMode preserved (already set).
			prModel: { provider: "claude", modelId: "opus-1m" },
			prEffort: DEFAULT_SETTINGS.defaultEffort,
			reviewFastMode: DEFAULT_SETTINGS.defaultFastMode,
		});
	});

	it("unsets stale review/pr models that left the catalog", () => {
		const { updateSettings } = renderUseEnsureDefaultModel({
			defaultModelId: "opus-1m",
			sections: [
				{
					id: "claude",
					label: "Claude Code",
					status: "ready",
					options: [
						{
							id: "opus-1m",
							provider: "claude",
							label: "Opus",
							cliModel: "opus-1m",
						},
					],
				},
				{
					id: "codex",
					label: "Codex",
					status: "ready",
					options: [
						{
							id: "gpt-5.5",
							provider: "codex",
							label: "GPT-5.5",
							cliModel: "gpt-5.5",
						},
					],
				},
			],
			settingsOverrides: {
				reviewModel: { provider: null, modelId: "gpt-5.2" },
				prModel: { provider: null, modelId: "gpt-5.3-codex" },
			},
		});

		// Default is valid, so only the delisted review/pr picks are reset to
		// null (→ fall back to the default at consumption time).
		expect(updateSettings).toHaveBeenCalledWith({
			reviewModel: null,
			prModel: null,
		});
	});

	const REFRESHED_SECTIONS = [
		{
			id: "claude" as const,
			label: "Claude Code",
			status: "ready" as const,
			options: [
				{
					id: "claude-fable-5-2[1m]",
					provider: "claude" as const,
					label: "Fable 5.2 1M",
					cliModel: "claude-fable-5-2[1m]",
				},
				{
					id: "claude-opus-5-5[1m]",
					provider: "claude" as const,
					label: "Opus 5.5 1M",
					cliModel: "claude-opus-5-5[1m]",
				},
			],
		},
		{
			id: "codex" as const,
			label: "Codex",
			status: "ready" as const,
			options: [
				{
					id: "gpt-6.3-astra",
					provider: "codex" as const,
					label: "GPT-6.3 Astra",
					cliModel: "gpt-6.3-astra",
				},
				{
					id: "gpt-6.2-sol",
					provider: "codex" as const,
					label: "GPT-6.2 Sol",
					cliModel: "gpt-6.2-sol",
				},
			],
		},
	];

	it("pins a fresh default to GPT-6.2 Sol", () => {
		const { updateSettings } = renderUseEnsureDefaultModel({
			defaultModelId: null,
			sections: REFRESHED_SECTIONS,
		});

		expect(updateSettings).toHaveBeenCalledWith(
			expect.objectContaining({
				defaultModel: { provider: "codex", modelId: "gpt-6.2-sol" },
			}),
		);
	});

	it("moves a default on a retired model to its same-family successor", () => {
		const { updateSettings } = renderUseEnsureDefaultModel({
			defaultModelId: "gpt-6-astra",
			sections: REFRESHED_SECTIONS,
		});

		expect(updateSettings).toHaveBeenCalledWith(
			expect.objectContaining({
				defaultModel: { provider: "codex", modelId: "gpt-6.3-astra" },
			}),
		);
	});

	it("moves retired review/pr picks to their successors", () => {
		const { updateSettings } = renderUseEnsureDefaultModel({
			defaultModelId: "claude-opus-5-5[1m]",
			sections: REFRESHED_SECTIONS,
			settingsOverrides: {
				reviewModel: { provider: "claude", modelId: "claude-fable-5[1m]" },
				prModel: { provider: "claude", modelId: "claude-opus-5[1m]" },
			},
		});

		expect(updateSettings).toHaveBeenCalledWith({
			reviewModel: { provider: "claude", modelId: "claude-fable-5-2[1m]" },
			prModel: { provider: "claude", modelId: "claude-opus-5-5[1m]" },
		});
	});

	it("falls back normally when the successor itself is not enabled", () => {
		const { updateSettings } = renderUseEnsureDefaultModel({
			defaultModelId: "gpt-5.6-terra",
			sections: REFRESHED_SECTIONS,
		});

		expect(updateSettings).toHaveBeenCalledWith(
			expect.objectContaining({
				defaultModel: { provider: "codex", modelId: "gpt-6.2-sol" },
			}),
		);
	});

	it("leaves a still-listed default and overrides untouched", () => {
		const { updateSettings } = renderUseEnsureDefaultModel({
			defaultModelId: "claude-opus-5-5[1m]",
			sections: REFRESHED_SECTIONS,
			settingsOverrides: {
				reviewModel: { provider: "codex", modelId: "gpt-6.3-astra" },
				prModel: { provider: "claude", modelId: "claude-fable-5-2[1m]" },
			},
		});

		expect(updateSettings).not.toHaveBeenCalled();
	});

	it("preserves an invalid saved model while any provider is still in error", () => {
		const { updateSettings } = renderUseEnsureDefaultModel({
			defaultModelId: "gpt-legacy",
			sections: [
				{
					id: "claude",
					label: "Claude Code",
					status: "ready",
					options: [
						{
							id: "opus-1m",
							provider: "claude",
							label: "Opus",
							cliModel: "opus-1m",
						},
					],
				},
				{
					id: "codex",
					label: "Codex",
					status: "error",
					options: [],
				},
			],
		});

		expect(updateSettings).not.toHaveBeenCalled();
	});
	// Regression: turning Local LLM off (or removing its model) drops the
	// local option from the catalog. A saved local pick must survive instead of
	// being swapped for a cloud model; the send then fails with "local model
	// unavailable".
	describe("saved local picks", () => {
		const LOCAL = { provider: "claude" as const, modelId: "helmor-local" };
		const CLOUD_ONLY = [
			{
				id: "claude" as const,
				label: "Claude Code",
				status: "ready" as const,
				options: [
					{
						id: "opus-1m",
						provider: "claude" as const,
						label: "Opus",
						cliModel: "opus-1m",
					},
				],
			},
		];

		it("never repairs a local default model to a cloud model", () => {
			const { updateSettings } = renderUseEnsureDefaultModel({
				defaultModelId: null,
				sections: CLOUD_ONLY,
				settingsOverrides: { defaultModel: LOCAL },
			});
			expect(updateSettings).not.toHaveBeenCalled();
		});

		it("never unsets local review/pr models missing from the catalog", () => {
			const { updateSettings } = renderUseEnsureDefaultModel({
				defaultModelId: "opus-1m",
				sections: CLOUD_ONLY,
				settingsOverrides: { reviewModel: LOCAL, prModel: LOCAL },
			});
			expect(updateSettings).not.toHaveBeenCalled();
		});
	});
});
