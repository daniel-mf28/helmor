import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test/render-with-providers";
import { CustomModelPathSection } from "./custom-model-path";

describe("CustomModelPathSection", () => {
	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it("picks up a new saved path even while focused, if the user hasn't typed", () => {
		const { rerender } = renderWithProviders(
			<CustomModelPathSection
				value="/a.gguf"
				disabled={false}
				onSave={vi.fn()}
			/>,
		);
		const input = screen.getByLabelText("Custom model path");
		input.focus();
		rerender(
			<CustomModelPathSection
				value="/b.gguf"
				disabled={false}
				onSave={vi.fn()}
			/>,
		);
		expect(input).toHaveValue("/b.gguf");
	});

	it("never overwrites what the user is typing", () => {
		const { rerender } = renderWithProviders(
			<CustomModelPathSection
				value="/a.gguf"
				disabled={false}
				onSave={vi.fn()}
			/>,
		);
		const input = screen.getByLabelText("Custom model path");
		fireEvent.change(input, { target: { value: "/typing/now" } });
		rerender(
			<CustomModelPathSection
				value="/b.gguf"
				disabled={false}
				onSave={vi.fn()}
			/>,
		);
		expect(input).toHaveValue("/typing/now");
	});

	it("does not save an unchanged path, and Escape restores the saved one", async () => {
		const onSave = vi.fn().mockResolvedValue(undefined);
		renderWithProviders(
			<CustomModelPathSection
				value="/a.gguf"
				disabled={false}
				onSave={onSave}
			/>,
		);
		const input = screen.getByLabelText("Custom model path");
		fireEvent.change(input, { target: { value: " /a.gguf " } });
		fireEvent.blur(input);
		fireEvent.change(input, { target: { value: "/oops" } });
		fireEvent.keyDown(input, { key: "Escape" });
		expect(input).toHaveValue("/a.gguf");
		await waitFor(() => expect(onSave).not.toHaveBeenCalled());
	});

	it("shows a checking state while validating", async () => {
		let resolve: () => void = () => {};
		const onSave = vi.fn(
			() =>
				new Promise<void>((r) => {
					resolve = r;
				}),
		);
		renderWithProviders(
			<CustomModelPathSection value="" disabled={false} onSave={onSave} />,
		);
		const input = screen.getByLabelText("Custom model path");
		fireEvent.change(input, { target: { value: "/m.gguf" } });
		fireEvent.blur(input);
		expect(await screen.findByText("Checking model file…")).toBeInTheDocument();
		resolve();
		expect(await screen.findByText("Saved")).toBeInTheDocument();
	});
});
