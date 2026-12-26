import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
	$getRoot,
	$getSelection,
	$isRangeSelection,
	KEY_ENTER_COMMAND,
	type LexicalEditor,
	PASTE_COMMAND,
} from "lexical";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImageBadgeNode } from "../image-badge-node";
import { PendingImageNode } from "../pending-image-node";
import { $extractComposerContent } from "../utils";
import { PasteImagePlugin } from "./paste-image-plugin";
import { SubmitPlugin } from "./submit-plugin";

const save = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ savePastedImage: save }));
afterEach(() => {
	cleanup();
	save.mockReset();
});

function setup() {
	let editor!: LexicalEditor;
	const submit = vi.fn();
	function CaptureEditor() {
		[editor] = useLexicalComposerContext();
		return null;
	}
	render(
		<LexicalComposer
			initialConfig={{
				namespace: "shift-enter",
				nodes: [ImageBadgeNode, PendingImageNode],
				onError: (error) => {
					throw error;
				},
			}}
		>
			<CaptureEditor />
			<PasteImagePlugin sessionId="test" />
			<SubmitPlugin disabled={false} onSubmit={submit} />
		</LexicalComposer>,
	);
	editor.update(
		() => {
			$getRoot().selectEnd();
		},
		{ discrete: true },
	);
	function insert(text: string) {
		editor.update(
			() => {
				const selection = $getSelection();
				if ($isRangeSelection(selection)) selection.insertRawText(text);
			},
			{ discrete: true },
		);
	}
	function newline() {
		const event = new KeyboardEvent("keydown", {
			key: "Enter",
			shiftKey: true,
			cancelable: true,
		});
		editor.dispatchCommand(KEY_ENTER_COMMAND, event);
		expect(event.defaultPrevented).toBe(true);
		expect(submit).not.toHaveBeenCalled();
	}
	const content = () => editor.getEditorState().read($extractComposerContent);
	return { editor, insert, newline, content };
}

describe("Shift+Enter after paste", () => {
	it("handles the break at keydown without waiting for WebKit beforeinput", () => {
		const { insert, newline, content } = setup();
		const path = "'/Users/daniel/Desktop/Website January'";
		// Lexical's plain text clipboard handler inserts via insertRawText.
		insert(path);
		newline();
		insert("some");
		insert("times");
		expect(content().text).toBe(`${path}\nsometimes`);
	});

	it("keeps typing below a pasted image path", async () => {
		const { editor, insert, newline, content } = setup();
		const path = "/Users/daniel/Desktop/Website January.png";
		await act(async () => {
			editor.dispatchCommand(PASTE_COMMAND, {
				clipboardData: { getData: () => path },
				preventDefault: vi.fn(),
			} as unknown as ClipboardEvent);
		});
		newline();
		insert("sometimes");
		expect(content().text).toBe(`@${path}\nsometimes`);
	});

	it.each([
		"before",
		"during",
	] as const)("keeps one break when the image saves %s typing", async (timing) => {
		const { editor, insert, newline, content } = setup();
		let finish!: (path: string) => void;
		save.mockReturnValueOnce(
			new Promise<string>((resolve) => {
				finish = resolve;
			}),
		);
		const file = new File(["img"], "photo.png", { type: "image/png" });
		await act(async () => {
			editor.dispatchCommand(PASTE_COMMAND, {
				clipboardData: { files: [file] },
				preventDefault: vi.fn(),
			} as unknown as ClipboardEvent);
		});
		newline();
		if (timing === "during") insert("some");
		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(
				expect.any(String),
				"image/png",
				"test",
			),
		);
		finish("/tmp/photo.png");
		await waitFor(() => expect(content().images).toEqual(["/tmp/photo.png"]));
		insert(timing === "during" ? "times" : "sometimes");
		expect(content().text).toBe("@/tmp/photo.png \nsometimes");
	});
});
