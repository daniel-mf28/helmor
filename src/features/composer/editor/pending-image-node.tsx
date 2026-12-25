/**
 * Inline "Saving…" placeholder that reserves the caret position of a pasted
 * clipboard image while its bytes are saved asynchronously. Once the save
 * resolves, PasteImagePlugin swaps it for a real ImageBadgeNode in place, so
 * text the user types meanwhile is never reordered and the caret never jumps.
 *
 * It contributes nothing to submitted text (content extraction ignores it) and
 * PasteImagePlugin removes any instance it isn't tracking (e.g. one restored
 * from a persisted draft), so it can never linger.
 */

import {
	$applyNodeReplacement,
	DecoratorNode,
	type LexicalNode,
	type SerializedLexicalNode,
} from "lexical";
import { LoaderCircleIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useI18n } from "@/lib/i18n";

function PendingImageBadge() {
	const { t } = useI18n();
	return (
		<span
			role="status"
			className="inline-flex select-none items-center gap-1 rounded-md bg-app-foreground/5 px-1.5 py-0.5 text-muted-foreground text-xs"
		>
			<LoaderCircleIcon
				className="size-3 shrink-0 animate-spin"
				strokeWidth={1.8}
				aria-hidden="true"
			/>
			{t("saving")}
		</span>
	);
}

export class PendingImageNode extends DecoratorNode<ReactNode> {
	static getType(): string {
		return "pending-image";
	}

	static clone(node: PendingImageNode): PendingImageNode {
		return new PendingImageNode(node.__key);
	}

	static importJSON(_serialized: SerializedLexicalNode): PendingImageNode {
		return $createPendingImageNode();
	}

	exportJSON(): SerializedLexicalNode {
		return { type: "pending-image", version: 1 };
	}

	createDOM(): HTMLElement {
		const span = document.createElement("span");
		span.setAttribute("data-pending-image", "true");
		span.style.display = "inline-flex";
		span.style.verticalAlign = "-1px";
		return span;
	}

	updateDOM(): false {
		return false;
	}

	isInline(): true {
		return true;
	}

	getTextContent(): string {
		return "";
	}

	decorate(): ReactNode {
		return <PendingImageBadge />;
	}
}

export function $createPendingImageNode(): PendingImageNode {
	return $applyNodeReplacement(new PendingImageNode());
}

export function $isPendingImageNode(
	node: LexicalNode | null | undefined,
): node is PendingImageNode {
	return node instanceof PendingImageNode;
}
