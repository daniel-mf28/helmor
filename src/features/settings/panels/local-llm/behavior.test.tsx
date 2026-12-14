import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type LocalLlmSettings } from "@/lib/settings";
import { renderWithProviders } from "@/test/render-with-providers";
import { LocalLlmBehaviorSection } from "./behavior";

function values(local: Partial<LocalLlmSettings> = {}): LocalLlmSettings {
	return { ...DEFAULT_SETTINGS.localLlm, enabled: true, ...local };
}

describe("LocalLlmBehaviorSection", () => {
	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it("defaults to thinking off, project instructions on, unload after 5 min", () => {
		expect(DEFAULT_SETTINGS.localLlm.thinking).toBe(false);
		expect(DEFAULT_SETTINGS.localLlm.readProjectInstructions).toBe(true);
		expect(DEFAULT_SETTINGS.localLlm.idleSleepMinutes).toBe(5);
		expect(DEFAULT_SETTINGS.localLlm.chatStateOnDisk).toBe(false);
	});

	it("each control saves only its own field", () => {
		const onSave = vi.fn();
		renderWithProviders(
			<LocalLlmBehaviorSection values={values()} onSave={onSave} />,
		);
		fireEvent.click(screen.getByRole("switch", { name: "Thinking" }));
		fireEvent.click(
			screen.getByRole("switch", { name: "Read project instructions" }),
		);
		fireEvent.click(
			screen.getByRole("switch", { name: "Keep chats ready on disk" }),
		);
		fireEvent.click(screen.getByRole("radio", { name: "Never" }));
		expect(onSave.mock.calls).toEqual([
			["thinking", true],
			["readProjectInstructions", false],
			["chatStateOnDisk", true],
			["idleSleepMinutes", 0],
		]);
	});

	it("offers Never / 2 / 5 / 10 / 30 minutes with the saved one selected", () => {
		renderWithProviders(
			<LocalLlmBehaviorSection
				values={values({ idleSleepMinutes: 10 })}
				onSave={vi.fn()}
			/>,
		);
		for (const label of ["Never", "2 min", "5 min", "10 min", "30 min"]) {
			expect(screen.getByRole("radio", { name: label })).toBeInTheDocument();
		}
		expect(screen.getByRole("radio", { name: "10 min" })).toHaveAttribute(
			"aria-checked",
			"true",
		);
	});
});
