import { afterEach } from "bun:test";
import { createSidecarEmitter } from "../emitter.js";
import type { SendMessageParams } from "../session-manager.js";
import type {
	CodexAppServer,
	CodexAppServerOptions,
	OnNotification,
	OnRequest,
} from "./app-server.js";
import { CodexAppServerManager } from "./app-server-manager.js";
export const IDLE_MS = 60_000;
interface SentRequest {
	method: string;
	params: Record<string, unknown>;
}

class FakeServer {
	killed = false;
	lastActivityAt = Date.now();
	pendingRequestCount = 0;
	readonly sent: SentRequest[] = [];
	onNotification: OnNotification;
	onRequest: OnRequest;
	turnSeq = 0;

	constructor(
		readonly opts: CodexAppServerOptions,
		private readonly threadId: string,
	) {
		this.onNotification = opts.onNotification;
		this.onRequest = opts.onRequest;
	}

	setHandlers(n: OnNotification, r: OnRequest): void {
		this.onNotification = n;
		this.onRequest = r;
	}
	setActiveRequestId(_id: string): void {}
	sendResponse(_id: string | number, _result: unknown): void {}
	writeNotification(_method: string, _params?: unknown): void {}
	kill(): void {
		this.killed = true;
	}

	async sendRequest<T>(method: string, params: unknown): Promise<T> {
		const p = (params ?? {}) as Record<string, unknown>;
		this.sent.push({ method, params: p });
		this.lastActivityAt = Date.now();
		switch (method) {
			case "thread/start":
				return { thread: { id: this.threadId } } as T;
			case "thread/resume":
				if (p.threadId === "missing") throw new Error("thread not found");
				return { thread: { id: p.threadId } } as T;
			case "turn/start":
				this.turnSeq += 1;
				return { turn: { id: `turn-${this.turnSeq}` } } as T;
			default:
				return {} as T;
		}
	}

	fire(method: string, params?: Record<string, unknown>) {
		this.lastActivityAt = Date.now();
		return this.onNotification({ method, params });
	}

	/** Pretend the child has been silent for `ms`. */
	goQuiet(ms: number): void {
		this.lastActivityAt = Date.now() - ms;
	}
}

function makeHarness(idleReleaseMs = IDLE_MS) {
	const servers: FakeServer[] = [];
	const manager = new CodexAppServerManager({
		idleReleaseMs,
		createServer: (opts) => {
			const s = new FakeServer(opts, `thr-${servers.length + 1}`);
			servers.push(s);
			return s as unknown as CodexAppServer;
		},
	});
	const events: Array<Record<string, unknown>> = [];
	const emitter = createSidecarEmitter((e) =>
		events.push(e as Record<string, unknown>),
	);
	// biome-ignore lint/suspicious/noExplicitAny: inspect private state
	const priv = manager as any;
	return { manager, servers, events, emitter, priv };
}

export function params(
	sessionId: string,
	overrides: Partial<SendMessageParams> = {},
): SendMessageParams {
	return {
		sessionId,
		prompt: "hello",
		model: undefined,
		cwd: "/tmp",
		resume: undefined,
		permissionMode: undefined,
		effortLevel: undefined,
		fastMode: undefined,
		images: [],
		...overrides,
	};
}

async function waitFor(cond: () => boolean): Promise<void> {
	for (let i = 0; i < 500; i++) {
		if (cond()) return;
		await new Promise((r) => setTimeout(r, 0));
	}
	throw new Error("timed out waiting for condition");
}

/** Start a turn and wait until `turn/start` has been acknowledged. */
export async function startTurn(
	h: ReturnType<typeof makeHarness>,
	requestId: string,
	p: SendMessageParams,
) {
	const before = h.servers.map((s) => s.turnSeq);
	const done = h.manager.sendMessage(requestId, p, h.emitter);
	await waitFor(() => {
		const ctx = h.priv.sessions.get(p.sessionId);
		const idx = ctx ? h.servers.indexOf(ctx.server) : -1;
		return (
			idx >= 0 &&
			(h.servers[idx]?.turnSeq ?? 0) > (before[idx] ?? 0) &&
			ctx.activeTurnId !== null
		);
	});
	const server = h.priv.sessions.get(p.sessionId).server as FakeServer;
	return { done, server, turnId: `turn-${server.turnSeq}` };
}

export async function runTurn(
	h: ReturnType<typeof makeHarness>,
	requestId: string,
	p: SendMessageParams,
) {
	const t = await startTurn(h, requestId, p);
	await t.server.fire("turn/completed", { turn: { id: t.turnId } });
	await t.done;
	return t.server;
}

let harnesses: Array<ReturnType<typeof makeHarness>> = [];
export function harness(idleReleaseMs?: number) {
	const h = makeHarness(idleReleaseMs);
	harnesses.push(h);
	return h;
}
afterEach(async () => {
	for (const h of harnesses) await h.manager.shutdown();
	harnesses = [];
});
