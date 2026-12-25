/**
 * Regression coverage for async clipboard-image paste: the image must land
 * where the caret was at paste time, typing during the save must not be
 * reordered or have its caret yanked, multiple files keep clipboard order,
 * and the save is filed under the session active at paste time.
 */

import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { LexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { act, cleanup, render } from "@testing-library/react";
import {
	$createParagraphNode,
	$createTextNode,
	$getRoot,
	$getSelection,
	$isRangeSelection,
	type LexicalEditor,
	PASTE_COMMAND,
	UNDO_COMMAND,
} from "lexical";
import { useContext } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImageBadgeNode } from "../image-badge-node";
import { PendingImageNode } from "../pending-image-node";
import { $extractComposerContent, $hasPendingImages } from "../utils";
import { PasteImagePlugin } from "./paste-image-plugin";
import { PendingImagesPlugin } from "./pending-images-plugin";

type Deferred = {
	resolve: (path: string) => void;
	reject: (err: Error) => void;
	sessionId: string;
};
const saves: Deferred[] = [];

vi.mock("@/lib/api", () => ({
	savePastedImage: vi.fn(
		(_data: string, _type: string, sessionId: string) =>
			new Promise<string>((resolve, reject) => {
				saves.push({ resolve, reject, sessionId });
			}),
	),
}));

beforeEach(() => {
	saves.length = 0;
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

function CaptureEditor({ onReady }: { onReady: (e: LexicalEditor) => void }) {
	const ctx = useContext(LexicalComposerContext);
	if (ctx) onReady(ctx[0]);
	return null;
}

const onPendingChange = vi.fn();

function setup(sessionId = "s1") {
	let editor!: LexicalEditor;
	onPendingChange.mockClear();
	const view = render(
		<LexicalComposer
			initialConfig={{
				namespace: "paste-image-test",
				onError: (error) => {
					throw error;
				},
				nodes: [ImageBadgeNode, PendingImageNode],
			}}
		>
			<PasteImagePlugin sessionId={sessionId} />
			<PendingImagesPlugin onChange={onPendingChange} />
			<HistoryPlugin />
			<CaptureEditor onReady={(e) => (editor = e)} />
		</LexicalComposer>,
	);
	const rerender = (next: string) =>
		view.rerender(
			<LexicalComposer
				initialConfig={{
					namespace: "paste-image-test",
					onError: (error) => {
						throw error;
					},
					nodes: [ImageBadgeNode, PendingImageNode],
				}}
			>
				<PasteImagePlugin sessionId={next} />
				<PendingImagesPlugin onChange={onPendingChange} />
				<HistoryPlugin />
				<CaptureEditor onReady={(e) => (editor = e)} />
			</LexicalComposer>,
		);
	return { editor: () => editor, rerender };
}

/** "hello world" with caret after "hello". */
function seed(editor: LexicalEditor) {
	editor.update(
		() => {
			const p = $createParagraphNode();
			const text = $createTextNode("hello world");
			p.append(text);
			$getRoot().append(p);
			text.select(5, 5);
		},
		{ discrete: true },
	);
}

function paste(editor: LexicalEditor, count: number) {
	const files = Array.from(
		{ length: count },
		(_, i) => new File([`img${i}`], `p${i}.png`, { type: "image/png" }),
	);
	const event = {
		clipboardData: { files, getData: () => "" },
		preventDefault: vi.fn(),
	};
	act(() => {
		editor.dispatchCommand(PASTE_COMMAND, event as unknown as ClipboardEvent);
	});
	return event;
}

function type(editor: LexicalEditor, text: string) {
	editor.update(
		() => {
			const sel = $getSelection();
			if ($isRangeSelection(sel)) sel.insertText(text);
		},
		{ discrete: true },
	);
}

async function waitForSaves(n: number) {
	await vi.waitFor(() => expect(saves.length).toBe(n));
}

async function flush() {
	await act(async () => {
		await new Promise((r) => setTimeout(r, 20));
	});
}

function content(editor: LexicalEditor) {
	return editor.getEditorState().read(() => $extractComposerContent());
}

describe("PasteImagePlugin async image paste", () => {
	it("inserts at the paste caret and keeps text typed during the save in order", async () => {
		const { editor } = setup();
		seed(editor());
		const event = paste(editor(), 1);
		expect(event.preventDefault).toHaveBeenCalled();
		type(editor(), "XYZ");
		await waitForSaves(1);
		type(editor(), "!");
		saves[0].resolve("/tmp/a.png");
		await flush();
		type(editor(), "?");

		const result = content(editor());
		expect(result.images).toEqual(["/tmp/a.png"]);
		expect(result.text).toBe("hello @/tmp/a.png XYZ!? world");
	});

	it("keeps clipboard order for multiple files even when saves resolve out of order", async () => {
		const { editor } = setup();
		seed(editor());
		paste(editor(), 2);
		await waitForSaves(2);
		saves[1].resolve("/tmp/second.png");
		await flush();
		saves[0].resolve("/tmp/first.png");
		await flush();
		expect(content(editor()).images).toEqual([
			"/tmp/first.png",
			"/tmp/second.png",
		]);
	});

	it("files the save under the session active at paste time", async () => {
		const { editor, rerender } = setup("s1");
		seed(editor());
		paste(editor(), 1);
		rerender("s2");
		await waitForSaves(1);
		expect(saves[0].sessionId).toBe("s1");
	});

	it("drops the image if the editor content was replaced before the save finished", async () => {
		const { editor } = setup();
		seed(editor());
		paste(editor(), 1);
		await waitForSaves(1);
		editor().update(
			() => {
				$getRoot().clear();
				const p = $createParagraphNode();
				p.append($createTextNode("other session draft"));
				$getRoot().append(p);
			},
			{ discrete: true },
		);
		saves[0].resolve("/tmp/a.png");
		await flush();
		expect(content(editor())).toMatchObject({
			images: [],
			text: "other session draft",
		});
	});

	it("removes the placeholder on save failure without disturbing typed text", async () => {
		const { editor } = setup();
		seed(editor());
		paste(editor(), 1);
		type(editor(), "abc");
		await waitForSaves(1);
		saves[0].reject(new Error("disk full"));
		await flush();
		const result = content(editor());
		expect(result.images).toEqual([]);
		expect(result.text).toBe("hello abc world");
	});

	it("strips untracked placeholders restored from a persisted draft", async () => {
		const { editor } = setup();
		const root = document.createElement("div");
		root.contentEditable = "true";
		document.body.appendChild(root);
		act(() => editor().setRootElement(root));
		const state = editor().parseEditorState(
			'{"root":{"children":[{"children":[{"type":"pending-image","version":1}],"direction":null,"format":"","indent":0,"type":"paragraph","version":1,"textFormat":0,"textStyle":""}],"direction":null,"format":"","indent":0,"type":"root","version":1}}',
		);
		act(() => editor().setEditorState(state));
		await flush();
		expect(JSON.stringify(editor().getEditorState().toJSON())).not.toContain(
			"pending-image",
		);
		act(() => editor().setRootElement(null));
		root.remove();
	});

	describe("pending-save submit gate", () => {
		function attachRoot(editor: LexicalEditor) {
			const root = document.createElement("div");
			root.contentEditable = "true";
			document.body.appendChild(root);
			act(() => editor.setRootElement(root));
			return () => {
				act(() => editor.setRootElement(null));
				root.remove();
			};
		}
		const pending = (editor: LexicalEditor) =>
			editor.getEditorState().read($hasPendingImages);

		it("reports pending while saving and clears once the image lands", async () => {
			const { editor } = setup();
			seed(editor());
			paste(editor(), 2);
			await waitForSaves(2);
			expect(pending(editor())).toBe(true);
			expect(onPendingChange).toHaveBeenLastCalledWith(true);
			saves[0].resolve("/tmp/a.png");
			await flush();
			// One of two still saving — still blocked.
			expect(onPendingChange).toHaveBeenLastCalledWith(true);
			saves[1].resolve("/tmp/b.png");
			await flush();
			expect(pending(editor())).toBe(false);
			expect(onPendingChange).toHaveBeenLastCalledWith(false);
		});

		it("clears pending when the save fails", async () => {
			const { editor } = setup();
			seed(editor());
			paste(editor(), 1);
			await waitForSaves(1);
			saves[0].reject(new Error("disk full"));
			await flush();
			expect(pending(editor())).toBe(false);
			expect(onPendingChange).toHaveBeenLastCalledWith(false);
		});

		it("clears pending when the paste is undone mid-save, and the late save is dropped", async () => {
			const { editor } = setup();
			const detach = attachRoot(editor());
			seed(editor());
			paste(editor(), 1);
			await flush();
			expect(pending(editor())).toBe(true);
			act(() => {
				editor().dispatchCommand(UNDO_COMMAND, undefined);
			});
			await flush();
			expect(pending(editor())).toBe(false);
			expect(onPendingChange).toHaveBeenLastCalledWith(false);
			await waitForSaves(1);
			saves[0].resolve("/tmp/a.png");
			await flush();
			expect(content(editor()).images).toEqual([]);
			detach();
		});

		it("undo after the save lands never resurrects a stuck placeholder", async () => {
			const { editor } = setup();
			const detach = attachRoot(editor());
			seed(editor());
			paste(editor(), 1);
			await waitForSaves(1);
			saves[0].resolve("/tmp/a.png");
			await flush();
			expect(content(editor()).images).toEqual(["/tmp/a.png"]);
			act(() => {
				editor().dispatchCommand(UNDO_COMMAND, undefined);
			});
			await flush();
			expect(pending(editor())).toBe(false);
			expect(onPendingChange).toHaveBeenLastCalledWith(false);
			detach();
		});
	});
});
