import {
	act,
	cleanup,
	fireEvent,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalLlmModelInspection, LocalLlmStatus } from "@/lib/api";
import { type AppSettings, DEFAULT_SETTINGS } from "@/lib/settings";
import { renderWithProviders } from "@/test/render-with-providers";
import { LocalLlmPanel } from "./index";

const GB = 1_073_741_824;
const LONG_PATH =
	"/Users/daniel/.lmstudio/models/huihui-ai/Huihui-Qwen4-35B-A3B-abliterated-GGUF/UD-IQ3_XXS/Qwen4-35B-A3B-UD-IQ3_XXS-00001-of-00002.gguf";

const api = vi.hoisted(() => ({
	getLocalLlmStatus: vi.fn(),
	listLocalLlmCatalog: vi.fn(),
	listLocalLlmDiscoveredModels: vi.fn(),
	detectLocalLlmHardware: vi.fn(),
	subscribeLocalLlmDownloads: vi.fn(),
	inspectLocalLlmModel: vi.fn(),
	inspectLocalLlmCatalogEntry: vi.fn(),
	selectLocalLlmModel: vi.fn(),
	setLocalLlmContextOverride: vi.fn(),
	activateLocalLlmModel: vi.fn(),
	startLocalLlm: vi.fn(),
	stopLocalLlm: vi.fn(),
	updateLocalLlmSettings: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/api")>();
	return { ...actual, ...api };
});

function status(overrides: Partial<LocalLlmStatus> = {}): LocalLlmStatus {
	return {
		enabled: true,
		runtimeFound: true,
		phase: "ready",
		starting: false,
		running: true,
		model: LONG_PATH,
		apiModel: "helmor-local",
		contextSize: 65_536,
		liveContextSize: 65_536,
		liveModel: LONG_PATH,
		liveIdleSleepMinutes: 5,
		pendingRestart: false,
		activeTurns: 0,
		gpuLayers: 99,
		reasoningMode: "off",
		endpoint: "http://127.0.0.1:60942",
		lastError: null,
		...overrides,
	};
}

function inspection(): LocalLlmModelInspection {
	return {
		architecture: "qwen4",
		name: "Qwen4",
		contextLength: 262_144,
		kvBytesPerToken: 24_576,
		modelBytes: 26.8 * GB,
		defaultContextTokens: 4_096,
		fitsMinContext: false,
		budget: {
			totalRamBytes: 32 * GB,
			headroomBytes: 4.8 * GB,
			weightBytes: 26.8 * GB,
			runtimeOverheadBytes: 1.34 * GB,
			kvBytesPerToken: 24_576,
		},
	};
}

function settingsWith(local: Partial<AppSettings["localLlm"]>): AppSettings {
	return {
		...DEFAULT_SETTINGS,
		localLlm: {
			...DEFAULT_SETTINGS.localLlm,
			enabled: true,
			model: LONG_PATH,
			...local,
		},
	};
}

describe("LocalLlmPanel", () => {
	beforeEach(() => {
		api.getLocalLlmStatus.mockResolvedValue(status());
		api.listLocalLlmCatalog.mockResolvedValue([]);
		api.listLocalLlmDiscoveredModels.mockResolvedValue([]);
		api.detectLocalLlmHardware.mockResolvedValue({
			totalRamGb: 32,
			recommendedEntryId: null,
		});
		api.subscribeLocalLlmDownloads.mockResolvedValue([]);
		api.inspectLocalLlmModel.mockResolvedValue(inspection());
		api.inspectLocalLlmCatalogEntry.mockResolvedValue(null);
		api.selectLocalLlmModel.mockResolvedValue(status());
		api.setLocalLlmContextOverride.mockResolvedValue(status());
	});
	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it("saves a custom path through one validated call — no separate start", async () => {
		renderWithProviders(
			<LocalLlmPanel settings={settingsWith({ model: "" })} />,
		);
		const input = await screen.findByLabelText("Custom model path");
		fireEvent.change(input, { target: { value: `  ${LONG_PATH}  ` } });
		fireEvent.blur(input);

		await waitFor(() =>
			expect(api.selectLocalLlmModel).toHaveBeenCalledWith(LONG_PATH),
		);
		expect(api.startLocalLlm).not.toHaveBeenCalled();
		expect(api.updateLocalLlmSettings).not.toHaveBeenCalled();
		expect(await screen.findByText("Saved")).toBeInTheDocument();
	});

	it("keeps the typed path and shows why when the file is rejected", async () => {
		api.selectLocalLlmModel.mockRejectedValue(
			new Error("Not a .gguf file: /tmp/notes.txt"),
		);
		renderWithProviders(
			<LocalLlmPanel settings={settingsWith({ model: "" })} />,
		);
		const input = await screen.findByLabelText("Custom model path");
		fireEvent.change(input, { target: { value: "/tmp/notes.txt" } });
		fireEvent.keyDown(input, { key: "Enter" });
		fireEvent.blur(input);

		expect(
			await screen.findByText(/Not saved: Not a \.gguf file/),
		).toBeInTheDocument();
		expect(input).toHaveValue("/tmp/notes.txt");
		expect(input).toHaveAttribute("aria-invalid", "true");
	});

	it("refreshes the context control when settings change underneath it", async () => {
		const { rerender } = renderWithProviders(
			<LocalLlmPanel
				settings={settingsWith({
					contextOverrides: { [`custom:${LONG_PATH}`]: 32_768 },
				})}
			/>,
		);
		expect(await screen.findByText("32K")).toBeInTheDocument();
		// Backend saved a new value and published SettingsChanged.
		rerender(
			<LocalLlmPanel
				settings={settingsWith({
					contextOverrides: { [`custom:${LONG_PATH}`]: 131_072 },
				})}
			/>,
		);
		expect(await screen.findByText("128K")).toBeInTheDocument();
	});

	it("shows a failed context save next to the control", async () => {
		api.setLocalLlmContextOverride.mockRejectedValue(
			new Error("persist Local LLM context override"),
		);
		renderWithProviders(
			<LocalLlmPanel
				settings={settingsWith({
					contextOverrides: { [`custom:${LONG_PATH}`]: 32_768 },
				})}
			/>,
		);
		await screen.findByText("32K");
		// Reset commits the hardware default (4K) directly.
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: /Reset/ }));
		});
		expect(api.setLocalLlmContextOverride).toHaveBeenCalledWith(
			`custom:${LONG_PATH}`,
			4_096,
		);
		expect(
			await screen.findByText(/Couldn't save: persist Local LLM/),
		).toBeInTheDocument();
	});

	it("is honest about memory: estimate wording and a no-fit warning", async () => {
		renderWithProviders(
			<LocalLlmPanel
				settings={settingsWith({
					contextOverrides: { [`custom:${LONG_PATH}`]: 262_144 },
				})}
			/>,
		);
		expect(
			await screen.findByText(/Estimated memory: about 40\.1 GB of 32\.0 GB/),
		).toBeInTheDocument();
		expect(
			screen.getByText(/Even the smallest context doesn't fit/),
		).toBeInTheDocument();
	});

	it("says Sleeping — not Running — when the model was unloaded", async () => {
		api.getLocalLlmStatus.mockResolvedValue(
			status({ phase: "sleeping", livePromptCacheMib: 2048 }),
		);
		renderWithProviders(<LocalLlmPanel settings={settingsWith({})} />);
		expect(await screen.findByText("Sleeping")).toBeInTheDocument();
		expect(screen.getByText(/unloaded to free memory/)).toBeInTheDocument();
		expect(
			screen.getByText(/Up to 2\.0 GB of saved chat state can stay in memory/),
		).toBeInTheDocument();
		expect(screen.queryByText("Ready")).not.toBeInTheDocument();
	});

	it("shows the live context, and flags saved changes that aren't live yet", async () => {
		api.getLocalLlmStatus.mockResolvedValue(
			status({
				contextSize: 131_072,
				liveContextSize: 65_536,
				pendingRestart: true,
				activeTurns: 1,
			}),
		);
		renderWithProviders(<LocalLlmPanel settings={settingsWith({})} />);
		expect(await screen.findByText("64K")).toBeInTheDocument();
		expect(
			screen.getByText(/wait until the running chats finish \(1 in progress\)/),
		).toBeInTheDocument();
	});

	it("lays the context control out to wrap in a narrow pane", async () => {
		renderWithProviders(<LocalLlmPanel settings={settingsWith({})} />);
		const apply = await screen.findByRole("button", { name: "Apply" });
		const row = apply.closest(".flex-wrap");
		expect(row).not.toBeNull();
		expect(
			document.querySelector("[class*='grid-cols-[auto_144px']"),
		).toBeNull();
		const readout = screen.getByText(/Estimated memory/);
		expect(readout.className).toContain("break-words");
		expect(readout.className).not.toContain("whitespace-nowrap");
	});

	it("surfaces a failed toggle save and puts the switch back", async () => {
		api.updateLocalLlmSettings.mockRejectedValue(new Error("disk full"));
		renderWithProviders(<LocalLlmPanel settings={settingsWith({})} />);
		const toggle = await screen.findByRole("switch", { name: "Local LLM" });
		expect(toggle).toHaveAttribute("aria-checked", "true");
		fireEvent.click(toggle);
		await waitFor(() =>
			expect(api.updateLocalLlmSettings).toHaveBeenCalledWith({
				enabled: false,
			}),
		);
		expect(
			await screen.findByText("Couldn't save: disk full"),
		).toBeInTheDocument();
		expect(toggle).toHaveAttribute("aria-checked", "true");
	});

	it("keeps showing a model that is still loaded after switching off", async () => {
		api.getLocalLlmStatus.mockResolvedValue(
			status({ enabled: false, phase: "ready" }),
		);
		renderWithProviders(
			<LocalLlmPanel settings={settingsWith({ enabled: false })} />,
		);
		expect(await screen.findByText("Ready")).toBeInTheDocument();
	});
});
