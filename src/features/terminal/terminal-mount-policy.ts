import { useEffect, useState } from "react";
import { subscribeToWorkspaceTerminalSessions } from "./terminal-session-store";

/**
 * Which Terminal-session panels (xterm instances) stay mounted.
 *
 * A mounted xterm holds its own 5000-line cell buffer + renderer state on top
 * of the store's replay buffer. Hidden panels are kept mounted only where
 * unmount + replay would be lossy — a LIVE TUI, whose incremental output
 * can't be faithfully replayed against a fresh screen. Everything else is
 * recoverable from the store's chunk buffer and is released:
 *   - exited sessions: the PTY is gone, the output is final; replay on
 *     re-show reproduces it (same path as a workspace switch-back).
 *   - sessions visited in another workspace: those panels already unmount
 *     on a workspace switch, so forgetting the visit just avoids eagerly
 *     re-mounting every one of them on switch-back.
 */
export type VisitedTerminal = { sessionId: string; workspaceId: string };

/** Drop visits from other workspaces; add the visible one. Returns `prev`
 *  unchanged (same reference) when nothing changes. */
export function nextVisitedTerminals(
	prev: readonly VisitedTerminal[],
	currentWorkspaceId: string | null,
	visible: VisitedTerminal | null,
): readonly VisitedTerminal[] {
	let next = currentWorkspaceId
		? prev.filter((entry) => entry.workspaceId === currentWorkspaceId)
		: prev;
	if (visible && !next.some((entry) => entry.sessionId === visible.sessionId)) {
		next = [...next, visible];
	}
	if (
		next.length === prev.length &&
		next.every((entry, index) => entry === prev[index])
	) {
		return prev;
	}
	return next;
}

/** Whether a terminal session's panel should be mounted right now. */
export function shouldMountTerminalPanel(
	sessionId: string,
	visibleTerminalId: string | null,
	visitedIds: ReadonlySet<string>,
	exitedIds: ReadonlySet<string>,
): boolean {
	if (sessionId === visibleTerminalId) return true;
	return visitedIds.has(sessionId) && !exitedIds.has(sessionId);
}

const EMPTY_IDS: ReadonlySet<string> = new Set();

/** Live set of this workspace's exited Terminal-session ids. */
export function useExitedTerminalSessionIds(
	workspaceId: string | null,
): ReadonlySet<string> {
	const [exited, setExited] = useState<ReadonlySet<string>>(EMPTY_IDS);
	useEffect(() => {
		if (!workspaceId) {
			setExited(EMPTY_IDS);
			return;
		}
		return subscribeToWorkspaceTerminalSessions(workspaceId, (sessions) => {
			const ids = sessions
				.filter((session) => session.status === "exited")
				.map((session) => session.sessionId);
			setExited((prev) =>
				prev.size === ids.length && ids.every((id) => prev.has(id))
					? prev
					: ids.length === 0
						? EMPTY_IDS
						: new Set(ids),
			);
		});
	}, [workspaceId]);
	return exited;
}
