/**
 * Idle release for long-lived Codex app-server children.
 *
 * Lifecycle context (verified against the managers):
 *   - Claude: every `sendMessage` owns one `query()` whose CLI child is
 *     `close()`d in the turn's `finally`. Nothing outlives a turn, so there
 *     is nothing to release.
 *   - Codex: `ensureContext` spawns one `codex app-server` per Helmor
 *     session and keeps it alive across turns until Stop / shutdown / an
 *     unexpected exit. Idle sessions therefore hold a process (plus its MCP
 *     servers) indefinitely.
 *
 * This module holds the pure eligibility policy and a tiny per-session timer
 * set. The manager decides *what* to kill; this decides *whether* it is safe.
 * Release is only ever a best-effort optimisation: whenever any signal
 * suggests the process might still matter, we keep it.
 *
 * Resume path: the manager remembers the released provider thread id and
 * the next `sendMessage` re-spawns via `thread/resume` (the same path a
 * sidecar restart already uses).
 */

/** Default idle window before a quiet Codex child is released. */
export const DEFAULT_CODEX_IDLE_RELEASE_MS = 15 * 60_000;
/** Floor so a misconfigured env can't thrash spawn/kill. */
export const MIN_CODEX_IDLE_RELEASE_MS = 30_000;
export const CODEX_IDLE_RELEASE_ENV = "HELMOR_CODEX_IDLE_RELEASE_MS";

/**
 * Resolve the idle window from env. `0` disables idle release entirely.
 * Unset / unparsable → default. Positive values are clamped to the floor.
 */
export function resolveIdleReleaseMs(
	env: Readonly<Record<string, string | undefined>>,
): number {
	const raw = env[CODEX_IDLE_RELEASE_ENV];
	if (raw === undefined || raw.trim() === "") {
		return DEFAULT_CODEX_IDLE_RELEASE_MS;
	}
	const parsed = Number(raw);
	if (!Number.isFinite(parsed) || parsed < 0) {
		return DEFAULT_CODEX_IDLE_RELEASE_MS;
	}
	if (parsed === 0) return 0;
	return Math.max(MIN_CODEX_IDLE_RELEASE_MS, Math.floor(parsed));
}

/** Everything the policy needs, captured at decision time. */
export interface IdleReleaseSnapshot {
	/** A `sendMessage` is registered (includes startup before the ctx exists). */
	readonly hasRegisteredTurn: boolean;
	/** turnResolve / turnReject still parked. */
	readonly hasTurnPromise: boolean;
	/** Codex reported a turn (ours or a goal continuation) not yet completed. */
	readonly activeTurnId: string | null;
	/** A stream still owns this context. */
	readonly activeRequestId: string | null;
	/** `steer()` holds the notification gate. */
	readonly steerInFlight: boolean;
	/** Approvals + user-input prompts parked for this session. */
	readonly pendingUserPrompts: number;
	/** JSON-RPC requests we sent and are still awaiting. */
	readonly pendingRpcs: number;
	/** Without a thread id there is nothing to resume into. */
	readonly providerThreadId: string | null;
	/** Main-thread turns completed on this process. 0 → rollout may not
	 *  exist on disk yet, so `thread/resume` could silently start fresh. */
	readonly completedTurns: number;
	/** A Codex goal is set (active or paused). Goals auto-spawn
	 *  continuation turns and are controlled via the live process. */
	readonly goalPresent: boolean;
	/** Known sub-agent threads that might still be running. */
	readonly subAgentThreads: number;
	readonly serverKilled: boolean;
	/** ms since the child last wrote anything to stdout. */
	readonly msSinceActivity: number;
}

export type IdleReleaseBlocker =
	| "already-gone"
	| "active-turn"
	| "steer-in-flight"
	| "waiting-for-user"
	| "rpc-in-flight"
	| "no-thread"
	| "no-completed-turn"
	| "goal-present"
	| "subagents"
	| "recent-activity";

/**
 * Returns `null` when releasing is safe, else the first reason not to.
 * Ordering is "most important reason first" for log readability only.
 */
export function idleReleaseBlocker(
	s: IdleReleaseSnapshot,
	idleMs: number,
): IdleReleaseBlocker | null {
	if (s.serverKilled) return "already-gone";
	if (
		s.hasRegisteredTurn ||
		s.hasTurnPromise ||
		s.activeTurnId !== null ||
		s.activeRequestId !== null
	) {
		return "active-turn";
	}
	if (s.steerInFlight) return "steer-in-flight";
	if (s.pendingUserPrompts > 0) return "waiting-for-user";
	if (s.pendingRpcs > 0) return "rpc-in-flight";
	if (!s.providerThreadId) return "no-thread";
	if (s.completedTurns < 1) return "no-completed-turn";
	if (s.goalPresent) return "goal-present";
	if (s.subAgentThreads > 0) return "subagents";
	if (!(s.msSinceActivity >= idleMs)) return "recent-activity";
	return null;
}

/** Goal statuses after which Codex no longer drives continuations AND the
 *  goal no longer needs live-process control (pause/clear). */
const FINISHED_GOAL_STATUSES = new Set(["complete", "completed", "cleared"]);

/** Interpret a `thread/goal/updated` goal payload. Unknown shapes are
 *  treated as present (conservative). */
export function isGoalPresent(goal: unknown): boolean {
	if (!goal || typeof goal !== "object") return false;
	const status = (goal as Record<string, unknown>).status;
	if (typeof status !== "string") return true;
	return !FINISHED_GOAL_STATUSES.has(status.toLowerCase());
}

export interface TimerApi {
	setTimeout(fn: () => void, ms: number): unknown;
	clearTimeout(handle: unknown): void;
}

const realTimers: TimerApi = {
	setTimeout(fn, ms) {
		const handle = setTimeout(fn, ms);
		// Never keep the sidecar alive just to reap an idle child.
		(handle as { unref?: () => void }).unref?.();
		return handle;
	},
	clearTimeout(handle) {
		clearTimeout(handle as ReturnType<typeof setTimeout>);
	},
};

/** One pending idle check per session. `idleMs === 0` makes it inert. */
export class IdleTimers {
	private readonly handles = new Map<string, unknown>();

	constructor(
		private readonly idleMs: number,
		private readonly onFire: (sessionId: string) => void,
		private readonly timers: TimerApi = realTimers,
	) {}

	get enabled(): boolean {
		return this.idleMs > 0;
	}

	/** (Re)arm the check for `sessionId`, `delayMs` defaulting to the window. */
	schedule(sessionId: string, delayMs: number = this.idleMs): void {
		if (!this.enabled) return;
		this.cancel(sessionId);
		const handle = this.timers.setTimeout(
			() => {
				if (this.handles.get(sessionId) !== handle) return;
				this.handles.delete(sessionId);
				this.onFire(sessionId);
			},
			Math.max(0, delayMs),
		);
		this.handles.set(sessionId, handle);
	}

	cancel(sessionId: string): void {
		const handle = this.handles.get(sessionId);
		if (handle === undefined) return;
		this.handles.delete(sessionId);
		this.timers.clearTimeout(handle);
	}

	has(sessionId: string): boolean {
		return this.handles.has(sessionId);
	}

	clear(): void {
		for (const handle of this.handles.values()) {
			this.timers.clearTimeout(handle);
		}
		this.handles.clear();
	}
}
