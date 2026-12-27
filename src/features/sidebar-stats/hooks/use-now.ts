import { useEffect, useState } from "react";

/** Wall-clock time (ms) that re-renders the caller every `intervalMs`, and
 *  immediately when the window becomes visible again (timers are throttled
 *  while the app is hidden). Countdowns MUST read time from here, not from a
 *  bare `Date.now()` in render: the React Compiler memoizes render output on
 *  props, so an inline `Date.now()` only re-evaluates when the data changes
 *  and the countdown freezes. */
export function useNow(intervalMs: number): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const tick = () => setNow(Date.now());
		const id = setInterval(tick, intervalMs);
		const onVisible = () => {
			if (document.visibilityState === "visible") tick();
		};
		document.addEventListener("visibilitychange", onVisible);
		window.addEventListener("focus", tick);
		return () => {
			clearInterval(id);
			document.removeEventListener("visibilitychange", onVisible);
			window.removeEventListener("focus", tick);
		};
	}, [intervalMs]);
	return now;
}
