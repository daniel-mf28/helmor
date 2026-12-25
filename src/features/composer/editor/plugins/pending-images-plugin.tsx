/**
 * Lexical plugin: report whether any pasted image is still being saved, so the
 * composer can block submit until every placeholder has become a real image
 * badge (or been removed). Derived from editor state on every content change,
 * so failure, undo, redo, or a draft reload can't leave it stuck.
 */

import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { useEffect } from "react";
import { $hasPendingImages } from "../utils";

export function PendingImagesPlugin({
	onChange,
}: {
	onChange: (hasPendingImages: boolean) => void;
}) {
	const [editor] = useLexicalComposerContext();

	useEffect(() => {
		onChange(editor.getEditorState().read($hasPendingImages));
		return editor.registerUpdateListener(
			({ editorState, dirtyElements, dirtyLeaves }) => {
				if (dirtyElements.size === 0 && dirtyLeaves.size === 0) return;
				onChange(editorState.read($hasPendingImages));
			},
		);
	}, [editor, onChange]);

	return null;
}
