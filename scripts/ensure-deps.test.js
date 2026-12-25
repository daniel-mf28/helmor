import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	depsState,
	hashInputs,
	rootInputs,
	sidecarInputs,
	writeStamp,
} from "./ensure-deps.mjs";

let repo;

beforeEach(() => {
	repo = mkdtempSync(join(tmpdir(), "ensure-deps-"));
	writeFileSync(join(repo, "package.json"), '{"name":"x"}');
	writeFileSync(join(repo, "bun.lock"), "lock-1");
	mkdirSync(join(repo, "apps", "marketing"), { recursive: true });
	writeFileSync(join(repo, "apps", "marketing", "package.json"), "{}");
	mkdirSync(join(repo, "sidecar"));
	writeFileSync(join(repo, "sidecar", "package.json"), "{}");
	writeFileSync(join(repo, "sidecar", "bun.lock"), "s-lock-1");
});

afterEach(() => {
	rmSync(repo, { recursive: true, force: true });
});

describe("ensure-deps", () => {
	it("includes workspace app manifests in root inputs", () => {
		expect(rootInputs(repo)).toEqual([
			join(repo, "package.json"),
			join(repo, "bun.lock"),
			join(repo, "apps", "marketing", "package.json"),
		]);
	});

	it("reports missing when node_modules is absent", () => {
		expect(depsState(repo, hashInputs(rootInputs(repo)))).toBe("missing");
	});

	it("treats node_modules without a stamp as stale (one-time no-op install)", () => {
		mkdirSync(join(repo, "node_modules"));
		expect(depsState(repo, hashInputs(rootInputs(repo)))).toBe("stale");
	});

	it("is fresh after stamping, and stale once the lockfile changes", () => {
		writeStamp(repo, hashInputs(rootInputs(repo)));
		expect(depsState(repo, hashInputs(rootInputs(repo)))).toBe("fresh");
		writeFileSync(join(repo, "bun.lock"), "lock-2");
		expect(depsState(repo, hashInputs(rootInputs(repo)))).toBe("stale");
	});

	it("tracks sidecar separately from root", () => {
		const sidecarDir = join(repo, "sidecar");
		writeStamp(sidecarDir, hashInputs(sidecarInputs(repo)));
		writeFileSync(join(repo, "bun.lock"), "lock-2");
		expect(depsState(sidecarDir, hashInputs(sidecarInputs(repo)))).toBe(
			"fresh",
		);
		writeFileSync(join(repo, "sidecar", "bun.lock"), "s-lock-2");
		expect(depsState(sidecarDir, hashInputs(sidecarInputs(repo)))).toBe(
			"stale",
		);
	});
});
