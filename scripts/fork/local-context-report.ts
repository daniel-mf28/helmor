#!/usr/bin/env bun
/**
 * TEMPORARY (`localContextMeter`): summarise local-model context use per
 * session from `local-context.jsonl`, split by whether the context saver
 * was on. Delete with `sidecar/src/claude/local-context-meter.ts`.
 *
 *   bun scripts/fork/local-context-report.ts            # release + dev logs
 *   bun scripts/fork/local-context-report.ts <file...>  # explicit files
 *   bun scripts/fork/local-context-report.ts --since 2h # only recent events
 *
 * A/B: `touch ~/helmor/local-context-saver-off` for the baseline (saver off,
 * checked per turn), `rm` it for the saver run; same prompts each time.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

type Event = {
	t: number;
	sid: string;
	ev: string;
	saver?: boolean;
	maxChars?: number | null;
	prompt?: string;
	tool?: string;
	chars?: number;
	keptChars?: number;
	failed?: boolean;
	input?: number;
	cacheRead?: number;
	cacheCreate?: number;
	output?: number;
	isError?: boolean;
};

const args = process.argv.slice(2);
let sinceMs = 0;
const sinceIdx = args.indexOf("--since");
if (sinceIdx >= 0) {
	const raw = args.splice(sinceIdx, 2)[1] ?? "";
	const m = /^(\d+)([mhd])$/.exec(raw);
	if (!m) throw new Error(`--since expects e.g. 30m, 2h, 1d (got "${raw}")`);
	const unit = { m: 60_000, h: 3_600_000, d: 86_400_000 }[
		m[2] as "m" | "h" | "d"
	];
	sinceMs = Date.now() - Number(m[1]) * unit;
}
const files = args.length
	? args
	: [join(homedir(), "helmor", "logs"), join(homedir(), "helmor-dev", "logs")]
			.map((d) => join(d, "local-context.jsonl"))
			.filter(existsSync);
if (files.length === 0) {
	console.log("No local-context.jsonl found. Run a local-model turn first.");
	process.exit(0);
}

const events: Event[] = files.flatMap((f) =>
	readFileSync(f, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l) as Event)
		.filter((e) => e.t >= sinceMs),
);

type Stats = {
	sid: string;
	saver: boolean;
	firstPrompt: string;
	turns: number;
	requests: number;
	peakContext: number;
	totalPrompt: number;
	compactions: number;
	tools: number;
	toolChars: number;
	keptChars: number;
	trimmed: number;
	errors: number;
	start: number;
	end: number;
};

const sessions = new Map<string, Stats>();
for (const e of events.sort((a, b) => a.t - b.t)) {
	let s = sessions.get(e.sid);
	if (!s) {
		s = {
			sid: e.sid,
			saver: false,
			firstPrompt: "",
			turns: 0,
			requests: 0,
			peakContext: 0,
			totalPrompt: 0,
			compactions: 0,
			tools: 0,
			toolChars: 0,
			keptChars: 0,
			trimmed: 0,
			errors: 0,
			start: e.t,
			end: e.t,
		};
		sessions.set(e.sid, s);
	}
	s.end = e.t;
	if (e.ev === "turn") {
		s.turns++;
		s.saver = e.saver === true;
		if (!s.firstPrompt) s.firstPrompt = (e.prompt ?? "").replace(/\s+/g, " ");
	} else if (e.ev === "usage") {
		const ctx = (e.input ?? 0) + (e.cacheRead ?? 0) + (e.cacheCreate ?? 0);
		s.requests++;
		s.totalPrompt += ctx;
		s.peakContext = Math.max(s.peakContext, ctx);
	} else if (e.ev === "compact") s.compactions++;
	else if (e.ev === "tool") {
		s.tools++;
		s.toolChars += e.chars ?? 0;
		s.keptChars += e.keptChars ?? 0;
		if ((e.keptChars ?? 0) < (e.chars ?? 0)) s.trimmed++;
	} else if (e.ev === "result" && e.isError) s.errors++;
}

const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`);
for (const group of [false, true]) {
	const rows = [...sessions.values()].filter((s) => s.saver === group);
	if (rows.length === 0) continue;
	console.log(`\n=== context saver ${group ? "ON" : "OFF (baseline)"} ===`);
	for (const s of rows) {
		const mins = ((s.end - s.start) / 60_000).toFixed(1);
		console.log(
			`- ${s.firstPrompt.slice(0, 60) || s.sid}\n` +
				`  turns ${s.turns}, model calls ${s.requests}, ${mins} min, errors ${s.errors}\n` +
				`  peak context ${k(s.peakContext)} tokens, avg ${k(Math.round(s.totalPrompt / Math.max(1, s.requests)))}, compactions ${s.compactions}\n` +
				`  tool calls ${s.tools} (${s.trimmed} trimmed), tool output ${k(s.toolChars)} chars -> ${k(s.keptChars)} sent`,
		);
	}
}
