import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_SETTINGS,
	type LocalLlmSettings,
	newerLocalLlm,
	SettingsContext,
	useSettings,
} from "@/lib/settings";
import { renderWithProviders } from "@/test/render-with-providers";
import { LocalLlmBehaviorSection } from "../behavior";
import { useLocalLlmFieldSave } from "./use-local-llm-field-save";

const api = vi.hoisted(() => ({ updateLocalLlmSettings: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/api")>();
	return { ...actual, ...api };
});

type Deferred = {
	resolve: (value: unknown) => void;
	reject: (error: unknown) => void;
};

/** Queue each save so the test decides when / in which order it returns. */
function deferSaves(): Deferred[] {
	const pending: Deferred[] = [];
	api.updateLocalLlmSettings.mockImplementation(
		() =>
			new Promise((resolve, reject) => {
				pending.push({ resolve, reject });
			}),
	);
	return pending;
}

const base: LocalLlmSettings = {
	...DEFAULT_SETTINGS.localLlm,
	enabled: true,
	model: "/m.gguf",
	revision: 1,
};
const saved = (local: Partial<LocalLlmSettings>) => ({ ...base, ...local });

/** Mirrors the app: settings in state, canonical/reload copies merged by
 *  revision (`newerLocalLlm`), exactly like `useAppBootstrap`. */
let reload: (copy: LocalLlmSettings) => void = () => {};
function Harness() {
	const [localLlm, setLocalLlm] = useState(base);
	const merge = (copy: LocalLlmSettings) =>
		setLocalLlm((current) => newerLocalLlm(current, copy));
	reload = merge;
	return (
		<SettingsContext.Provider
			value={{
				settings: { ...DEFAULT_SETTINGS, localLlm },
				isLoaded: true,
				updateSettings: async () => {},
				acceptLocalLlmSettings: merge,
			}}
		>
			<Controls />
		</SettingsContext.Provider>
	);
}

function Controls() {
	const { settings } = useSettings();
	const fields = useLocalLlmFieldSave(settings.localLlm);
	return (
		<>
			<LocalLlmBehaviorSection values={fields.values} onSave={fields.save} />
			{fields.failure ? <p>failed: {fields.failure.message}</p> : null}
		</>
	);
}

const thinking = () => screen.getByRole("switch", { name: "Thinking" });

describe("useLocalLlmFieldSave", () => {
	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it("rapid clicks: one save in flight per field, the newest queued click wins", async () => {
		const saves = deferSaves();
		renderWithProviders(<Harness />);
		fireEvent.click(thinking()); // on
		await act(async () => {});
		fireEvent.click(thinking()); // off
		fireEvent.click(thinking()); // on
		fireEvent.click(thinking()); // off
		expect(thinking()).toHaveAttribute("aria-checked", "false");
		await act(async () => {});
		// Only the first click is in flight; the rest wait behind it.
		expect(api.updateLocalLlmSettings.mock.calls).toEqual([
			[{ thinking: true }],
		]);

		await act(async () =>
			saves[0].resolve(saved({ thinking: true, revision: 2 })),
		);
		// Superseded clicks were never sent; only the newest follows.
		expect(api.updateLocalLlmSettings.mock.calls).toEqual([
			[{ thinking: true }],
			[{ thinking: false }],
		]);
		expect(thinking()).toHaveAttribute("aria-checked", "false");
		await act(async () =>
			saves[1].resolve(saved({ thinking: false, revision: 3 })),
		);
		expect(thinking()).toHaveAttribute("aria-checked", "false");
	});

	/** The round-2 gap: the backend runs each call on its own thread, so two
	 *  in-flight saves can COMMIT in reverse order, giving the older click
	 *  the higher revision. This fake backend commits whatever is pending
	 *  newest-first; the last click must still be what's saved. */
	it("reverse backend commit order can't make an older click win", async () => {
		const db = { ...base, thinking: false, idleSleepMinutes: 5 };
		const queue: Array<{
			patch: Record<string, unknown>;
			done: (v: unknown) => void;
		}> = [];
		let maxInFlight = 0;
		api.updateLocalLlmSettings.mockImplementation(
			(patch: Record<string, unknown>) =>
				new Promise((done) => {
					queue.push({ patch, done });
					maxInFlight = Math.max(maxInFlight, queue.length);
				}),
		);
		const commitNewestFirst = async () => {
			while (queue.length > 0) {
				const call = queue.pop();
				if (!call) break;
				Object.assign(db, call.patch);
				db.revision += 1;
				await act(async () => call.done({ ...db }));
			}
		};
		renderWithProviders(<Harness />);
		for (const label of ["Never", "2 min", "30 min", "10 min"]) {
			fireEvent.click(screen.getByRole("radio", { name: label }));
		}
		for (let i = 0; i < 5; i += 1) {
			await act(async () => {});
			await commitNewestFirst();
		}
		expect(maxInFlight).toBe(1);
		expect(db.idleSleepMinutes).toBe(10);
		expect(screen.getByRole("radio", { name: "10 min" })).toHaveAttribute(
			"aria-checked",
			"true",
		);
	});

	it("a stale reload between edits doesn't revert, and the next save sends only its field", async () => {
		const saves = deferSaves();
		renderWithProviders(<Harness />);
		fireEvent.click(thinking());
		await act(async () => {});
		await act(async () =>
			saves[0].resolve(saved({ thinking: true, revision: 2 })),
		);
		expect(thinking()).toHaveAttribute("aria-checked", "true");

		// A reload that read the row before that save lands late.
		act(() => reload(saved({ thinking: false, revision: 1 })));
		expect(thinking()).toHaveAttribute("aria-checked", "true");

		fireEvent.click(screen.getByRole("radio", { name: "Never" }));
		await act(async () => {});
		expect(api.updateLocalLlmSettings).toHaveBeenLastCalledWith({
			idleSleepMinutes: 0,
		});
	});

	it("a rejected idle save rolls back and says why", async () => {
		const saves = deferSaves();
		renderWithProviders(<Harness />);
		fireEvent.click(screen.getByRole("radio", { name: "Never" }));
		await act(async () => {});
		expect(screen.getByRole("radio", { name: "Never" })).toHaveAttribute(
			"aria-checked",
			"true",
		);
		await act(async () => saves[0].reject(new Error("database is locked")));
		expect(screen.getByRole("radio", { name: "5 min" })).toHaveAttribute(
			"aria-checked",
			"true",
		);
		expect(screen.getByText("failed: database is locked")).toBeInTheDocument();
	});

	it("a rejected thinking save rolls back; an older failure under a newer success stays quiet", async () => {
		const saves = deferSaves();
		renderWithProviders(<Harness />);
		fireEvent.click(thinking()); // on
		await act(async () => {});
		await act(async () => saves[0].reject(new Error("nope")));
		expect(thinking()).toHaveAttribute("aria-checked", "false");
		expect(screen.getByText("failed: nope")).toBeInTheDocument();

		fireEvent.click(thinking()); // on — sent
		await act(async () => {});
		fireEvent.click(thinking()); // off — queued behind it
		await act(async () => saves[1].reject(new Error("stale failure")));
		expect(screen.queryByText(/stale failure/)).not.toBeInTheDocument();
		await act(async () =>
			saves[2].resolve(saved({ thinking: false, revision: 2 })),
		);
		expect(thinking()).toHaveAttribute("aria-checked", "false");
	});
});
