/**
 * Context saver for local-model turns: a PostToolUse hook that keeps any
 * oversized tool result inside the small on-device context window.
 *
 * The full output is written to a file; the model gets the head and tail
 * plus that file's path so it can read or grep the rest on demand. The
 * result's shape is preserved (only long strings are cut) because the CLI
 * rejects a replacement that doesn't match the tool's output shape.
 *
 * File tools are left alone: Read is already token-capped by the CLI
 * (`CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS`) and a cut file body would
 * mislead Edit/Write.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type LocalContextSaverConfig = { readonly maxChars: number };

const SKIPPED_TOOLS = new Set([
	"Read",
	"Edit",
	"MultiEdit",
	"Write",
	"NotebookEdit",
]);

/** Below this a string isn't worth cutting (marker text alone is ~250). */
const MIN_KEPT_CHARS = 600;

export type ShrinkResult = {
	readonly output: unknown;
	readonly originalChars: number;
	readonly keptChars: number;
	readonly spillPath: string | null;
};

/** Total characters across every string in a JSON-like value. */
export function countChars(value: unknown): number {
	if (typeof value === "string") return value.length;
	if (Array.isArray(value)) return value.reduce((n, v) => n + countChars(v), 0);
	if (value && typeof value === "object") {
		let n = 0;
		for (const v of Object.values(value)) n += countChars(v);
		return n;
	}
	return 0;
}

export function shouldShrinkTool(toolName: string): boolean {
	return !SKIPPED_TOOLS.has(toolName);
}

/**
 * Cut `output` so its strings total about `maxChars`. Each long string gets
 * a share of the budget proportional to its length. Returns the original
 * object untouched when it already fits.
 */
export function shrinkToolOutput(
	output: unknown,
	maxChars: number,
	spill: (full: string) => string,
): ShrinkResult {
	const originalChars = countChars(output);
	if (originalChars <= maxChars) {
		return { output, originalChars, keptChars: originalChars, spillPath: null };
	}
	let spillPath: string | null = null;
	const spillOnce = () => {
		spillPath ??= spill(fullText(output));
		return spillPath;
	};
	const cut = (value: unknown): unknown => {
		if (typeof value === "string") {
			const share = Math.max(
				MIN_KEPT_CHARS,
				Math.floor((maxChars * value.length) / originalChars),
			);
			return value.length > share
				? cutString(value, share, spillOnce())
				: value;
		}
		if (Array.isArray(value)) return value.map(cut);
		if (value && typeof value === "object") {
			return Object.fromEntries(
				Object.entries(value).map(([k, v]) => [k, cut(v)]),
			);
		}
		return value;
	};
	const shrunk = cut(output);
	return {
		output: shrunk,
		originalChars,
		keptChars: countChars(shrunk),
		spillPath,
	};
}

/** Head (60%) + marker + tail (40%), about `budget` chars long. */
export function cutString(value: string, budget: number, path: string): string {
	const head = Math.floor(budget * 0.6);
	const tail = budget - head;
	const omitted = value.length - head - tail;
	const lines = countLines(value.slice(head, value.length - tail));
	const marker =
		`\n\n[... ${omitted} characters (${lines} lines) cut to save context. ` +
		`Full output saved to ${path} — search it with grep or read parts of it ` +
		`with Read offset/limit if you need what was cut.]\n\n`;
	return value.slice(0, head) + marker + value.slice(value.length - tail);
}

function countLines(s: string): number {
	let n = 1;
	for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) n++;
	return n;
}

/** Plain text of every string in the output, for the spill file. */
function fullText(output: unknown): string {
	const parts: string[] = [];
	const walk = (v: unknown, label: string) => {
		if (typeof v === "string") {
			if (v.length > 0) parts.push(label ? `===== ${label} =====\n${v}` : v);
		} else if (Array.isArray(v)) {
			for (const [i, x] of v.entries()) {
				walk(x, label ? `${label}[${i}]` : `[${i}]`);
			}
		} else if (v && typeof v === "object") {
			for (const [k, x] of Object.entries(v))
				walk(x, label ? `${label}.${k}` : k);
		}
	};
	walk(output, "");
	const [only] = parts;
	return parts.length === 1 && only !== undefined
		? only.replace(/^===== .* =====\n/, "")
		: parts.join("\n\n");
}

/** Spill files live outside the workspace so they never show up in diffs. */
export function spillDirFor(sessionId: string): string {
	const safe = sessionId.replace(/[^A-Za-z0-9_-]/g, "_");
	return join(tmpdir(), "helmor-local-output", safe);
}

export function writeSpill(
	dir: string,
	toolUseId: string,
	full: string,
): string {
	mkdirSync(dir, { recursive: true });
	const safe = toolUseId.replace(/[^A-Za-z0-9_-]/g, "_") || "output";
	const path = join(dir, `${safe}.txt`);
	writeFileSync(path, full);
	return path;
}
