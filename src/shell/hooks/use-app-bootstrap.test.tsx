import { invoke } from "@tauri-apps/api/core";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { publishShellEvent } from "@/shell/event-bus";
import { useAppBootstrap } from "./use-app-bootstrap";

const invokeMock = vi.mocked(invoke);

describe("useAppBootstrap settings reload", () => {
	it("a Local LLM change reloads only that field, keeping in-flight edits elsewhere", async () => {
		invokeMock.mockImplementation(async (command: string) => {
			if (command === "get_app_settings") {
				return {
					"app.onboarding_completed": "true",
					"app.zoom_level": "1",
					"app.local_llm": JSON.stringify({
						enabled: true,
						model: "/a.gguf",
						contextOverrides: { "custom:/a.gguf": 32768 },
					}),
				};
			}
			return undefined;
		});
		const { result } = renderHook(() => useAppBootstrap());
		await waitFor(() => expect(result.current.appSettings).not.toBeNull());

		// User changes zoom; its save hasn't landed in the DB yet.
		act(() => {
			void result.current.settingsContextValue.updateSettings({
				zoomLevel: 1.25,
			});
		});
		// Backend writes a new context size and publishes SettingsChanged.
		invokeMock.mockImplementation(async (command: string) => {
			if (command === "get_app_settings") {
				return {
					"app.onboarding_completed": "true",
					"app.zoom_level": "1",
					"app.local_llm": JSON.stringify({
						enabled: true,
						model: "/a.gguf",
						contextOverrides: { "custom:/a.gguf": 131072 },
					}),
				};
			}
			return undefined;
		});
		act(() => {
			publishShellEvent({ type: "reload-settings", key: "app.local_llm" });
		});

		await waitFor(() =>
			expect(
				result.current.appSettings?.localLlm.contextOverrides?.[
					"custom:/a.gguf"
				],
			).toBe(131072),
		);
		expect(result.current.appSettings?.zoomLevel).toBe(1.25);
	});

	it("ignores a reload that carries an older Local LLM revision", async () => {
		const row = (revision: number, thinking: boolean) => ({
			"app.onboarding_completed": "true",
			"app.local_llm": JSON.stringify({
				enabled: true,
				model: "/a.gguf",
				thinking,
				revision,
			}),
		});
		invokeMock.mockImplementation(async (command: string) =>
			command === "get_app_settings" ? row(7, true) : undefined,
		);
		const { result } = renderHook(() => useAppBootstrap());
		await waitFor(() =>
			expect(result.current.appSettings?.localLlm.revision).toBe(7),
		);
		invokeMock.mockImplementation(async (command: string) =>
			command === "get_app_settings" ? row(6, false) : undefined,
		);
		act(() => {
			publishShellEvent({ type: "reload-settings", key: null });
		});
		await new Promise((r) => setTimeout(r, 20));
		expect(result.current.appSettings?.localLlm.thinking).toBe(true);
		expect(result.current.appSettings?.localLlm.revision).toBe(7);
	});
});
