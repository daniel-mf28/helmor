/**
 * Lexical plugin: intercept paste to handle:
 * 1. Clipboard image data (e.g. screenshot Cmd+Shift+4) → save to temp file → ImageBadgeNode
 * 2. Text image paths (e.g. /Users/x/screenshot.png) → ImageBadgeNode
 * 3. Large plain text/code payloads → CustomTagBadgeNode with hover preview
 *
 * Uses CRITICAL priority to run before PlainTextPlugin's own paste handler.
 */

import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
	$createLineBreakNode,
	$createParagraphNode,
	$createTextNode,
	$getNodeByKey,
	$getRoot,
	$getSelection,
	$isElementNode,
	$isRangeSelection,
	COMMAND_PRIORITY_CRITICAL,
	type LexicalNode,
	type NodeKey,
	PASTE_COMMAND,
} from "lexical";
import { useEffect, useRef } from "react";
import { savePastedImage } from "@/lib/api";
import { buildComposerPreviewInsertItem } from "@/lib/composer-insert";
import { isImagePath } from "@/lib/path-util";
import { $createCustomTagBadgeNode } from "../custom-tag-badge-node";
import { $createImageBadgeNode } from "../image-badge-node";
import {
	$createPendingImageNode,
	$isPendingImageNode,
	PendingImageNode,
} from "../pending-image-node";

/** Read a File/Blob as a base64 string (without the data: prefix). */
function readFileAsBase64(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const result = reader.result as string;
			const base64 = result.split(",")[1] ?? result;
			resolve(base64);
		};
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(file);
	});
}

/** Append a node at the end of the last paragraph and move cursor after it. */
function $appendToEnd(...nodes: LexicalNode[]) {
	const root = $getRoot();
	let lastChild = root.getLastChild();
	if (!lastChild || !$isElementNode(lastChild)) {
		lastChild = $createParagraphNode();
		root.append(lastChild);
	}
	const paragraph = lastChild as import("lexical").ElementNode;
	for (const node of nodes) {
		paragraph.append(node);
	}
	// Append a trailing space so cursor lands after the badge
	const spacer = $createTextNode(" ");
	paragraph.append(spacer);
	spacer.select(1, 1);
}

function getClipboardData(event: unknown) {
	if (!event || typeof event !== "object" || !("clipboardData" in event)) {
		return null;
	}

	return (
		(
			event as {
				clipboardData?: {
					files?: File[] | FileList;
					getData?: (format: string) => string;
				} | null;
			}
		).clipboardData ?? null
	);
}

export function PasteImagePlugin({
	sessionId,
}: {
	/**
	 * Paste-cache bucket id: composer's bound `sessions.id` or its
	 * provisional UUID. Always non-null — parent resolves
	 * `bound ?? provisional` before passing. Read via ref so a session
	 * switch doesn't re-register the paste command.
	 */
	sessionId: string;
}) {
	const [editor] = useLexicalComposerContext();
	const sessionIdRef = useRef<string>(sessionId);
	sessionIdRef.current = sessionId;
	/** Placeholders this plugin is still waiting to fill. */
	const pendingKeysRef = useRef<Set<NodeKey>>(new Set());

	// Any placeholder we aren't tracking (restored from a persisted draft,
	// copied, or orphaned by an editor-state swap) is removed immediately.
	useEffect(() => {
		if (!editor.hasNodes([PendingImageNode])) return;
		return editor.registerMutationListener(PendingImageNode, (mutations) => {
			const orphans = [...mutations]
				.filter(
					([key, type]) =>
						type !== "destroyed" && !pendingKeysRef.current.has(key),
				)
				.map(([key]) => key);
			if (orphans.length === 0) return;
			editor.update(
				() => {
					for (const key of orphans) {
						const node = $getNodeByKey(key);
						if ($isPendingImageNode(node)) node.remove();
					}
				},
				{ tag: "history-merge" },
			);
		});
	}, [editor]);

	useEffect(() => {
		return editor.registerCommand(
			PASTE_COMMAND,
			(event) => {
				const clipboardData = getClipboardData(event);
				if (!clipboardData) return false;

				// --- Case 1: Clipboard contains image file(s) (screenshot paste) ---
				const imageFiles: File[] = [];
				for (const file of Array.from(clipboardData.files ?? [])) {
					if (file.type.startsWith("image/")) {
						imageFiles.push(file);
					}
				}

				if (imageFiles.length > 0) {
					event.preventDefault();

					// Reserve each image's slot at the caret at paste time, in
					// clipboard order. The async save later swaps the placeholder in
					// place — it never touches the selection, so typing during the
					// save stays where the user put it. The session id is captured
					// at paste time so a session switch can't misfile the image.
					const pasteSessionId = sessionIdRef.current;
					const savePlaceholder = (file: File, key: NodeKey) => {
						const settle = (savedPath: string | null) => {
							editor.update(
								() => {
									pendingKeysRef.current.delete(key);
									const placeholder = $getNodeByKey(key);
									// Gone = user deleted it or the editor was reloaded
									// (e.g. session switch) — drop the image silently.
									if (!$isPendingImageNode(placeholder)) return;
									if (savedPath) {
										placeholder.replace($createImageBadgeNode(savedPath));
									} else {
										placeholder.remove();
									}
								},
								{ tag: "history-merge" },
							);
						};
						readFileAsBase64(file)
							.then((base64) =>
								savePastedImage(base64, file.type, pasteSessionId),
							)
							.then(settle, (err) => {
								console.error("[PasteImagePlugin] Failed to save image:", err);
								settle(null);
							});
					};

					// PASTE_COMMAND may dispatch inside an active update, in which case
					// this callback is deferred — so the saves start from inside it,
					// once the placeholder keys actually exist.
					editor.update(() => {
						const placeholders = imageFiles.map(() =>
							$createPendingImageNode(),
						);
						for (const node of placeholders) {
							pendingKeysRef.current.add(node.getKey());
						}
						const selection = $getSelection();
						if ($isRangeSelection(selection)) {
							selection.insertNodes([...placeholders, $createTextNode(" ")]);
						} else {
							$appendToEnd(...placeholders);
						}
						imageFiles.forEach((file, index) => {
							savePlaceholder(file, placeholders[index].getKey());
						});
					});

					return true;
				}

				// --- Case 2: Clipboard contains text with image paths ---
				const text = clipboardData.getData?.("text/plain") ?? "";
				if (!text) return false;

				const lines = text.split("\n");
				const hasImages = lines.some((line) => isImagePath(line.trim()));
				if (hasImages) {
					event.preventDefault();

					editor.update(() => {
						const selection = $getSelection();
						if (!$isRangeSelection(selection)) return;

						for (let i = 0; i < lines.length; i++) {
							const line = lines[i].trim();
							if (isImagePath(line)) {
								selection.insertNodes([$createImageBadgeNode(line)]);
							} else if (line) {
								selection.insertNodes([$createTextNode(line)]);
							}
							if (i < lines.length - 1 && (line || i === 0)) {
								selection.insertNodes([$createLineBreakNode()]);
							}
						}
					});

					return true;
				}

				// --- Case 3: Clipboard contains large plain text/code ---
				const previewInsertItem = buildComposerPreviewInsertItem({
					content: text,
				});
				if (!previewInsertItem) {
					return false;
				}

				event.preventDefault();

				editor.update(() => {
					const selection = $getSelection();
					const badgeNode = $createCustomTagBadgeNode({
						id: previewInsertItem.key ?? crypto.randomUUID(),
						label: previewInsertItem.label,
						submitText: previewInsertItem.submitText,
						preview: previewInsertItem.preview ?? null,
					});
					const spacer = $createTextNode(" ");

					if ($isRangeSelection(selection)) {
						selection.insertNodes([badgeNode, spacer]);
						return;
					}

					$appendToEnd(badgeNode);
				});

				return true;
			},
			COMMAND_PRIORITY_CRITICAL,
		);
	}, [editor]);

	return null;
}
