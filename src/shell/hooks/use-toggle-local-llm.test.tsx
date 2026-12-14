import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_SETTINGS,
	type LocalLlmSettings,
	SettingsContext,
} from "@/lib/settings";
import { useToggleLocalLlm } from "./use-toggle-local-llm";

const mocks = vi.hoisted(() => ({
	updateLocalLlmSettings: vi.fn(),
	success: vi.fn(),
	error: vi.fn(),
}));

vi.mock("@/lib/api", async () => {
	const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
	return { ...actual, updateLocalLlmSettings: mocks.updateLocalLlmSettings };
});

vi.mock("sonner", () => ({
	toast: Object.assign(vi.fn(), {
		success: mocks.success,
		error: mocks.error,
	}),
}));

afterEach(() => vi.clearAllMocks());

function setup(enabled: boolean) {
	const accept = vi.fn();
	const settings = {
		...DEFAULT_SETTINGS,
		localLlm: { ...DEFAULT_SETTINGS.localLlm, enabled, revision: 4 },
	};
	const wrapper = ({ children }: { children: ReactNode }) => (
		<SettingsContext.Provider
			value={{
				settings,
				isLoaded: true,
				updateSettings: vi.fn(),
				acceptLocalLlmSettings: accept,
			}}
		>
			{children}
		</SettingsContext.Provider>
	);
	const { result } = renderHook(() => useToggleLocalLlm(), { wrapper });
	return { toggle: result.current, accept };
}

describe("useToggleLocalLlm", () => {
	it("saves the opposite of the saved value and adopts the reply", async () => {
		const canonical: LocalLlmSettings = {
			...DEFAULT_SETTINGS.localLlm,
			enabled: true,
			revision: 5,
		};
		mocks.updateLocalLlmSettings.mockResolvedValue(canonical);
		const { toggle, accept } = setup(false);
		await act(() => toggle());
		expect(mocks.updateLocalLlmSettings).toHaveBeenCalledWith({
			enabled: true,
		});
		expect(accept).toHaveBeenCalledWith(
			expect.objectContaining({ enabled: true, revision: 5 }),
		);
		expect(mocks.success).toHaveBeenCalledWith("Local LLM on");
	});

	it("turns it off when it is on", async () => {
		mocks.updateLocalLlmSettings.mockResolvedValue({
			...DEFAULT_SETTINGS.localLlm,
			enabled: false,
			revision: 5,
		});
		const { toggle } = setup(true);
		await act(() => toggle());
		expect(mocks.updateLocalLlmSettings).toHaveBeenCalledWith({
			enabled: false,
		});
		expect(mocks.success).toHaveBeenCalledWith("Local LLM off");
	});

	it("surfaces a failed save and adopts nothing", async () => {
		mocks.updateLocalLlmSettings.mockRejectedValue(new Error("disk full"));
		const { toggle, accept } = setup(false);
		await act(() => toggle());
		expect(accept).not.toHaveBeenCalled();
		expect(mocks.error).toHaveBeenCalledWith(
			"Couldn't switch Local LLM: disk full",
		);
	});
});
