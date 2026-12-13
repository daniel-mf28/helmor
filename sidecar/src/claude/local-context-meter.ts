/**
 * TEMPORARY measurement for the local-model context saver. Appends one JSON
 * line per event to `local-context.jsonl` in the log dir so before/after
 * runs can be compared with `scripts/fork/local-context-report.ts`.
 *
 * Remove this file (and its call sites, all tagged `localContextMeter`)
 * once the saver's keep/drop decision is made.
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type MeterEvent =
	| {
			ev: "turn";
			saver: boolean;
			maxChars: number | null;
			prompt: string;
	  }
	| {
			ev: "tool";
			tool: string;
			chars: number;
			keptChars: number;
			failed: boolean;
	  }
	| {
			ev: "usage";
			input: number;
			cacheRead: number;
			cacheCreate: number;
			output: number;
	  }
	| { ev: "compact" }
	| { ev: "result"; turns: number | null; isError: boolean };

export function meterPath(): string {
	const dir = process.env.HELMOR_LOG_DIR || join(tmpdir(), "helmor-logs");
	return join(dir, "local-context.jsonl");
}

export function recordMeter(
	sessionId: string,
	requestId: string,
	event: MeterEvent,
	path = meterPath(),
): void {
	try {
		mkdirSync(join(path, ".."), { recursive: true });
		appendFileSync(
			path,
			`${JSON.stringify({ t: Date.now(), sid: sessionId, rid: requestId, ...event })}\n`,
		);
	} catch {
		// Measurement must never break a turn.
	}
}

type Usage = {
	input_tokens?: number;
	cache_read_input_tokens?: number;
	cache_creation_input_tokens?: number;
	output_tokens?: number;
};

/** Records per-request usage, compactions and the turn result from the SDK
 *  stream. Each assistant message id is recorded once. */
export function createStreamMeter(sessionId: string, requestId: string) {
	const seen = new Set<string>();
	return (message: unknown) => {
		const m = message as {
			type?: string;
			subtype?: string;
			num_turns?: number;
			is_error?: boolean;
			message?: { id?: string; usage?: Usage };
		};
		if (m.type === "assistant" && m.message?.usage) {
			const id = m.message.id ?? "";
			if (id && seen.has(id)) return;
			if (id) seen.add(id);
			const u = m.message.usage;
			recordMeter(sessionId, requestId, {
				ev: "usage",
				input: u.input_tokens ?? 0,
				cacheRead: u.cache_read_input_tokens ?? 0,
				cacheCreate: u.cache_creation_input_tokens ?? 0,
				output: u.output_tokens ?? 0,
			});
		} else if (m.type === "system" && m.subtype === "compact_boundary") {
			recordMeter(sessionId, requestId, { ev: "compact" });
		} else if (m.type === "result") {
			recordMeter(sessionId, requestId, {
				ev: "result",
				turns: m.num_turns ?? null,
				isError: m.is_error === true,
			});
		}
	};
}
