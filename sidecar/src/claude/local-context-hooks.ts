/**
 * `query()` hooks for local-model turns: the context saver's PostToolUse
 * trimming, plus the temporary `localContextMeter` tool-size recording.
 */

import type {
	HookCallbackMatcher,
	HookEvent,
	HookJSONOutput,
	PostToolUseFailureHookInput,
	PostToolUseHookInput,
} from "@anthropic-ai/claude-agent-sdk";
import { logger } from "../logger.js";
import { recordMeter } from "./local-context-meter.js";
import {
	countChars,
	type LocalContextSaverConfig,
	shouldShrinkTool,
	shrinkToolOutput,
	spillDirFor,
	writeSpill,
} from "./local-context-saver.js";

export type LocalContextHookOptions = {
	readonly sessionId: string;
	readonly requestId: string;
	readonly saver: LocalContextSaverConfig | undefined;
	/** Temporary measurement switch (`localContextMeter`). */
	readonly meter: boolean;
};

type Hooks = Partial<Record<HookEvent, HookCallbackMatcher[]>>;

export function buildLocalContextHooks(
	opts: LocalContextHookOptions,
): Hooks | undefined {
	const { sessionId, requestId, saver, meter } = opts;
	if (!saver && !meter) return undefined;

	const postToolUse = async (raw: unknown): Promise<HookJSONOutput> => {
		const input = raw as PostToolUseHookInput;
		const tool = input.tool_name;
		let output: unknown = input.tool_response;
		let keptChars = countChars(output);
		const chars = keptChars;
		let replaced = false;
		if (saver && shouldShrinkTool(tool)) {
			try {
				const result = shrinkToolOutput(output, saver.maxChars, (full) =>
					writeSpill(spillDirFor(sessionId), input.tool_use_id, full),
				);
				if (result.spillPath) {
					output = result.output;
					keptChars = result.keptChars;
					replaced = true;
					logger.info(`[${requestId}] local context saver trimmed output`, {
						tool,
						chars,
						keptChars,
						spillPath: result.spillPath,
					});
				}
			} catch (err) {
				// Never break a tool call: fall back to the original output.
				logger.error(`[${requestId}] local context saver failed`, {
					tool,
					error: String(err),
				});
			}
		}
		if (meter) {
			recordMeter(sessionId, requestId, {
				ev: "tool",
				tool,
				chars,
				keptChars,
				failed: false,
			});
		}
		return replaced
			? {
					hookSpecificOutput: {
						hookEventName: "PostToolUse",
						updatedToolOutput: output,
					},
				}
			: {};
	};

	const hooks: Hooks = {
		PostToolUse: [{ hooks: [postToolUse] }],
	};
	if (meter) {
		const postToolUseFailure = async (
			raw: unknown,
		): Promise<HookJSONOutput> => {
			const input = raw as PostToolUseFailureHookInput;
			const chars = input.error?.length ?? 0;
			recordMeter(sessionId, requestId, {
				ev: "tool",
				tool: input.tool_name,
				chars,
				keptChars: chars,
				failed: true,
			});
			return {};
		};
		hooks.PostToolUseFailure = [{ hooks: [postToolUseFailure] }];
	}
	return hooks;
}
