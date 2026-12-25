import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_SETTINGS,
	DEFAULT_START_SURFACE_PREFERENCES,
	getPreloadedSettings,
	LEGACY_SETTING_KEYS,
	loadSettings,
	newerLocalLlm,
	readRepoPreference,
	saveSettings,
	writeRepoPreference,
} from "./settings";

const invokeMock = vi.mocked(invoke);

function installTestLocalStorage() {
	const store = new Map<string, string>();
	const storage = {
		getItem: vi.fn((key: string) => store.get(key) ?? null),
		setItem: vi.fn((key: string, value: string) => {
			store.set(key, value);
		}),
		removeItem: vi.fn((key: string) => {
			store.delete(key);
		}),
		clear: vi.fn(() => {
			store.clear();
		}),
	};
	Object.defineProperty(window, "localStorage", {
		value: storage,
		configurable: true,
	});
	Object.defineProperty(globalThis, "localStorage", {
		value: storage,
		configurable: true,
	});
}

describe("settings", () => {
	beforeEach(() => {
		installTestLocalStorage();
		invokeMock.mockReset();
	});

	it("hydrates start-surface preferences from the current storage key", async () => {
		invokeMock.mockResolvedValue({
			"app.start_surface_preferences": JSON.stringify({
				createState: "backlog",
				repoId: "repo-1",
				sourceBranchByRepoId: { "repo-1": "release/next" },
				modeByRepoId: { "repo-1": "local" },
				branchIntentByRepoId: { "repo-1": "use_branch" },
			}),
		});

		const settings = await loadSettings();

		expect(settings.startSurfacePreferences).toEqual({
			createState: "backlog",
			repoId: "repo-1",
			sourceBranchByRepoId: { "repo-1": "release/next" },
			modeByRepoId: { "repo-1": "local" },
			branchIntentByRepoId: { "repo-1": "use_branch" },
			chatModeActive: false,
			terminalModeActive: false,
			composerModelByContextKey: {},
			composerEffortByContextKey: {},
			composerPermissionModeByContextKey: {},
			composerFastModeByContextKey: {},
		});
	});

	it("hydrates start-surface composer picks and drops malformed values", async () => {
		invokeMock.mockResolvedValue({
			"app.start_surface_preferences": JSON.stringify({
				composerModelByContextKey: {
					"start:chat": { provider: "anthropic", modelId: "claude-x" },
					"start:repo:r1": { modelId: 42 },
					"start:repo:r2": "claude-y",
				},
				composerEffortByContextKey: { "start:repo:r1": "high" },
				composerPermissionModeByContextKey: { "start:chat": "plan" },
				composerFastModeByContextKey: {
					"start:repo:r1": true,
					"start:chat": "nope",
				},
			}),
		});

		const settings = await loadSettings();
		const prefs = settings.startSurfacePreferences;
		expect(prefs.composerModelByContextKey).toEqual({
			"start:chat": { provider: "anthropic", modelId: "claude-x" },
		});
		expect(prefs.composerEffortByContextKey).toEqual({
			"start:repo:r1": "high",
		});
		expect(prefs.composerPermissionModeByContextKey).toEqual({
			"start:chat": "plan",
		});
		expect(prefs.composerFastModeByContextKey).toEqual({
			"start:repo:r1": true,
		});
	});

	it("migrates legacy chat entries in modeByRepoId into chatModeActive", async () => {
		invokeMock.mockResolvedValue({
			"app.start_surface_preferences": JSON.stringify({
				repoId: "repo-1",
				modeByRepoId: {
					"repo-1": "chat",
					"repo-2": "worktree",
				},
			}),
		});

		const settings = await loadSettings();

		// chat must be stripped from the repo record (it's no longer
		// repo-bound), and the top-level toggle must capture the user's
		// last intent so re-entering the start surface is unsurprising.
		expect(settings.startSurfacePreferences.modeByRepoId).toEqual({
			"repo-2": "worktree",
		});
		expect(settings.startSurfacePreferences.chatModeActive).toBe(true);
	});

	it("respects an explicit chatModeActive when present", async () => {
		invokeMock.mockResolvedValue({
			"app.start_surface_preferences": JSON.stringify({
				repoId: "repo-1",
				modeByRepoId: { "repo-1": "worktree" },
				chatModeActive: true,
			}),
		});

		const settings = await loadSettings();
		expect(settings.startSurfacePreferences.chatModeActive).toBe(true);
		expect(settings.startSurfacePreferences.modeByRepoId).toEqual({
			"repo-1": "worktree",
		});
	});

	it("hydrates per-repo mode and branch-intent and drops invalid entries", async () => {
		invokeMock.mockResolvedValue({
			"app.start_surface_preferences": JSON.stringify({
				modeByRepoId: {
					"repo-1": "local",
					"repo-2": "worktree",
					"repo-3": "bogus",
					"": "local",
				},
				branchIntentByRepoId: {
					"repo-1": "use_branch",
					"repo-2": "from_branch",
					"repo-3": "nope",
				},
			}),
		});

		const settings = await loadSettings();

		expect(settings.startSurfacePreferences.modeByRepoId).toEqual({
			"repo-1": "local",
			"repo-2": "worktree",
		});
		expect(settings.startSurfacePreferences.branchIntentByRepoId).toEqual({
			"repo-1": "use_branch",
			"repo-2": "from_branch",
		});
	});

	const LEGACY_KEY = LEGACY_SETTING_KEYS.startSurfacePreferences;
	const CURRENT_KEY = "app.start_surface_preferences";

	it("migrates legacy storage key and drops retired fields", async () => {
		invokeMock.mockResolvedValue({
			[LEGACY_KEY]: JSON.stringify({
				createState: "backlog",
				repoId: "repo-1",
				mode: "local",
				branchIntent: "use_branch",
				inboxProviderTab: "github",
				inboxProviderSourceTab: "github_pr",
				inboxStateFilterBySource: { github_pr: "merged" },
				openInboxCards: [{ id: "c" }],
				sourceBranchByRepoId: { "repo-1": "main" },
				modeByRepoId: { "repo-1": "local" },
				branchIntentByRepoId: { "repo-1": "use_branch" },
			}),
		});

		const settings = await loadSettings();

		expect(settings.startSurfacePreferences).toEqual({
			createState: "backlog",
			repoId: "repo-1",
			sourceBranchByRepoId: { "repo-1": "main" },
			modeByRepoId: { "repo-1": "local" },
			branchIntentByRepoId: { "repo-1": "use_branch" },
			chatModeActive: false,
			terminalModeActive: false,
			composerModelByContextKey: {},
			composerEffortByContextKey: {},
			composerPermissionModeByContextKey: {},
			composerFastModeByContextKey: {},
		});

		const writeCall = invokeMock.mock.calls.find(
			([command]) => command === "update_app_settings",
		);
		expect(writeCall).toBeDefined();
		const writtenMap = (
			writeCall?.[1] as { settingsMap: Record<string, string> } | undefined
		)?.settingsMap;
		expect(writtenMap?.[CURRENT_KEY]).toEqual(expect.any(String));
		expect(writtenMap?.[LEGACY_KEY]).toBe("");
	});

	it("prefers the current key when both legacy and current are present", async () => {
		invokeMock.mockResolvedValue({
			[CURRENT_KEY]: JSON.stringify({ repoId: "new" }),
			[LEGACY_KEY]: JSON.stringify({ repoId: "old" }),
		});

		const settings = await loadSettings();
		expect(settings.startSurfacePreferences.repoId).toBe("new");
		const wroteAnything = invokeMock.mock.calls.some(
			([command]) => command === "update_app_settings",
		);
		expect(wroteAnything).toBe(false);
	});

	it("saves start-surface preferences as one JSON blob under the new key", async () => {
		invokeMock.mockResolvedValue(undefined);

		await saveSettings({
			startSurfacePreferences: {
				...DEFAULT_START_SURFACE_PREFERENCES,
				sourceBranchByRepoId: { "repo-1": "main" },
				modeByRepoId: { "repo-1": "local" },
			},
		});

		expect(invokeMock).toHaveBeenCalledWith(
			"update_app_settings",
			expect.objectContaining({
				settingsMap: expect.objectContaining({
					"app.start_surface_preferences": expect.stringContaining(
						"sourceBranchByRepoId",
					),
				}),
			}),
		);
	});

	it("never writes Local LLM through the generic save (backend-owned row)", async () => {
		invokeMock.mockResolvedValue(undefined);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

		await saveSettings({
			zoomLevel: 1.1,
			localLlm: {
				...DEFAULT_SETTINGS.localLlm,
				enabled: true,
				model: "/stale/old.gguf",
				contextOverrides: { "custom:/stale/old.gguf": 4096 },
			},
		});
		warn.mockRestore();

		const touchedLocalLlm = invokeMock.mock.calls.some(
			([command, args]) =>
				command === "update_local_llm_settings" ||
				JSON.stringify(args ?? {}).includes("app.local_llm"),
		);
		expect(touchedLocalLlm).toBe(false);
		expect(invokeMock).toHaveBeenCalledWith("update_app_settings", {
			settingsMap: { "app.zoom_level": "1.1" },
		});
	});

	it("keeps the newer Local LLM copy by revision", () => {
		const older = {
			...DEFAULT_SETTINGS.localLlm,
			thinking: false,
			revision: 4,
		};
		const newer = { ...DEFAULT_SETTINGS.localLlm, thinking: true, revision: 5 };
		expect(newerLocalLlm(newer, older)).toBe(newer);
		expect(newerLocalLlm(older, newer)).toBe(newer);
		expect(newerLocalLlm(undefined, older)).toBe(older);
	});

	it("reports a failed save inside the app instead of swallowing it", async () => {
		invokeMock.mockRejectedValue(new Error("disk full"));
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		Object.defineProperty(window, "__TAURI_INTERNALS__", {
			value: {},
			configurable: true,
		});
		try {
			await expect(saveSettings({ zoomLevel: 1.1 })).rejects.toThrow(
				"disk full",
			);
		} finally {
			delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
			errorSpy.mockRestore();
		}
		// Outside the desktop app there's no backend; stay quiet.
		await expect(saveSettings({ zoomLevel: 1.1 })).resolves.toBeUndefined();
	});

	it("parses the idle unload setting and rejects odd values", async () => {
		invokeMock.mockResolvedValue({
			"app.local_llm": JSON.stringify({ enabled: true, idleSleepMinutes: 30 }),
		});
		expect((await loadSettings()).localLlm.idleSleepMinutes).toBe(30);
		invokeMock.mockResolvedValue({
			"app.local_llm": JSON.stringify({ enabled: true, idleSleepMinutes: 7 }),
		});
		expect((await loadSettings()).localLlm.idleSleepMinutes).toBe(5);
		invokeMock.mockResolvedValue({
			"app.local_llm": JSON.stringify({ enabled: true }),
		});
		expect((await loadSettings()).localLlm.idleSleepMinutes).toBe(5);
	});

	it("readRepoPreference returns record entry, falls back, and tolerates missing repoId", () => {
		const record = { "repo-1": "local" as const };
		expect(readRepoPreference(record, "repo-1", "worktree")).toBe("local");
		expect(readRepoPreference(record, "repo-2", "worktree")).toBe("worktree");
		expect(readRepoPreference(record, null, "worktree")).toBe("worktree");
		expect(readRepoPreference(record, undefined, "worktree")).toBe("worktree");
		expect(readRepoPreference({}, "repo-1", "worktree")).toBe("worktree");
	});

	it("writeRepoPreference returns a new record without mutating the input", () => {
		const before = { "repo-1": "local" as const };
		const after = writeRepoPreference(before, "repo-2", "worktree");
		expect(after).toEqual({ "repo-1": "local", "repo-2": "worktree" });
		expect(before).toEqual({ "repo-1": "local" });
		expect(after).not.toBe(before);
	});

	it("preloads terminal font from localStorage", () => {
		window.localStorage.setItem("helmor-terminal-font-family", "Berkeley Mono");

		const settings = getPreloadedSettings();

		expect(settings.terminalFontFamily).toBe("Berkeley Mono");
	});

	it("falls back from removed color themes and accepts Catppuccin", () => {
		window.localStorage.setItem("helmor-light-theme", "banana");
		window.localStorage.setItem("helmor-dark-theme", "catppuccin-mocha");

		const settings = getPreloadedSettings();

		expect(settings.lightTheme).toBe("default");
		expect(settings.darkTheme).toBe("catppuccin-mocha");
	});

	it("accepts the pastel and paper presets", () => {
		window.localStorage.setItem("helmor-light-theme", "warm-paper");
		window.localStorage.setItem("helmor-dark-theme", "kanagawa");

		const settings = getPreloadedSettings();

		expect(settings.lightTheme).toBe("warm-paper");
		expect(settings.darkTheme).toBe("kanagawa");
	});

	it("preloads Ink & Coral for either appearance mode", () => {
		window.localStorage.setItem("helmor-light-theme", "ink-coral");
		window.localStorage.setItem("helmor-dark-theme", "ink-coral");

		const settings = getPreloadedSettings();

		expect(settings.lightTheme).toBe("ink-coral");
		expect(settings.darkTheme).toBe("ink-coral");
	});

	it("hydrates and saves terminal font from localStorage", async () => {
		window.localStorage.setItem(
			"helmor-terminal-font-family",
			"JetBrains Mono",
		);
		invokeMock.mockResolvedValue({});

		const settings = await loadSettings();

		expect(settings.terminalFontFamily).toBe("JetBrains Mono");

		await saveSettings({ terminalFontFamily: "Berkeley Mono" });
		expect(window.localStorage.getItem("helmor-terminal-font-family")).toBe(
			"Berkeley Mono",
		);

		await saveSettings({ terminalFontFamily: null });
		expect(
			window.localStorage.getItem("helmor-terminal-font-family"),
		).toBeNull();
	});

	it("hydrates and saves the last app surface", async () => {
		invokeMock.mockResolvedValue({
			"app.last_surface": "workspace-start",
		});

		const settings = await loadSettings();

		expect(settings.lastSurface).toBe("workspace-start");

		invokeMock.mockResolvedValue(undefined);
		await saveSettings({
			lastSurface: "workspace",
		});

		expect(invokeMock).toHaveBeenLastCalledWith(
			"update_app_settings",
			expect.objectContaining({
				settingsMap: expect.objectContaining({
					"app.last_surface": "workspace",
				}),
			}),
		);
	});

	it("hydrates and saves terminal hover expansion", async () => {
		invokeMock.mockResolvedValue({
			"app.terminal_hover_expansion": "false",
		});

		const settings = await loadSettings();

		expect(settings.terminalHoverExpansion).toBe(false);

		invokeMock.mockResolvedValue(undefined);
		await saveSettings({ terminalHoverExpansion: true });

		expect(invokeMock).toHaveBeenLastCalledWith(
			"update_app_settings",
			expect.objectContaining({
				settingsMap: expect.objectContaining({
					"app.terminal_hover_expansion": "true",
				}),
			}),
		);
	});

	it("hydrates and saves auto-archive-on-merge toggle", async () => {
		invokeMock.mockResolvedValue({
			"app.auto_archive_on_merge": "true",
		});

		const enabled = await loadSettings();
		expect(enabled.autoArchiveOnMerge).toBe(true);

		invokeMock.mockResolvedValue({});
		const defaulted = await loadSettings();
		expect(defaulted.autoArchiveOnMerge).toBe(false);

		invokeMock.mockResolvedValue(undefined);
		await saveSettings({ autoArchiveOnMerge: true });

		expect(invokeMock).toHaveBeenLastCalledWith(
			"update_app_settings",
			expect.objectContaining({
				settingsMap: expect.objectContaining({
					"app.auto_archive_on_merge": "true",
				}),
			}),
		);
	});

	it("parses legacy bare model ids as provider-less ModelRefs", async () => {
		invokeMock.mockResolvedValue({
			"app.default_model_id": "gpt-5.5",
			"app.review_model_id": "default",
			"app.pr_model_id": "default",
		});

		const settings = await loadSettings();

		expect(settings.defaultModel).toEqual({
			provider: null,
			modelId: "gpt-5.5",
		});
		expect(settings.reviewModel).toEqual({
			provider: null,
			modelId: "default",
		});
		expect(settings.prModel).toEqual({ provider: null, modelId: "default" });
	});

	it("parses the JSON {provider, modelId} form", async () => {
		invokeMock.mockResolvedValue({
			"app.default_model_id": JSON.stringify({
				provider: "codex",
				modelId: "codex:acme/gpt-5.5",
			}),
		});

		const settings = await loadSettings();

		expect(settings.defaultModel).toEqual({
			provider: "codex",
			modelId: "codex:acme/gpt-5.5",
		});
		expect(settings.reviewModel).toBeNull();
	});

	it("serializes a ModelRef pref as JSON and clears on null", async () => {
		invokeMock.mockResolvedValue({});

		await saveSettings({
			defaultModel: { provider: "codex", modelId: "codex:acme/gpt-5.5" },
			reviewModel: null,
		});

		const writeCall = invokeMock.mock.calls.find(
			([command]) => command === "update_app_settings",
		);
		const writtenMap = (
			writeCall?.[1] as { settingsMap: Record<string, string> } | undefined
		)?.settingsMap;
		expect(writtenMap?.["app.default_model_id"]).toBe(
			JSON.stringify({ provider: "codex", modelId: "codex:acme/gpt-5.5" }),
		);
		expect(writtenMap?.["app.review_model_id"]).toBe("");
	});

	it("parses official enabled model ids", async () => {
		invokeMock.mockResolvedValue({
			"app.claude_enabled_model_ids": JSON.stringify(["default"]),
			"app.codex_enabled_model_ids": JSON.stringify([]),
		});

		const settings = await loadSettings();

		expect(settings.claudeEnabledModelIds).toEqual(["default"]);
		expect(settings.codexEnabledModelIds).toEqual([]);
	});

	it("defaults enabled model ids to null when unset", async () => {
		invokeMock.mockResolvedValue({});

		const settings = await loadSettings();

		expect(settings.claudeEnabledModelIds).toBeNull();
		expect(settings.codexEnabledModelIds).toBeNull();
	});
});
