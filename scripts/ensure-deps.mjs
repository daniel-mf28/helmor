#!/usr/bin/env node
/**
 * Lazy dependency install for fresh worktrees.
 *
 * `helmor.json`'s setup no longer runs `bun install` up front. Instead, the
 * dev / build / test / typecheck / lint scripts call this first. It hashes the
 * manifests + lockfiles and compares against a stamp inside `node_modules`:
 *
 * - root `node_modules` missing or stale  -> `bun install` at the repo root
 *   (its postinstall also installs `sidecar/`)
 * - only `sidecar/node_modules` missing or stale -> `bun install` in sidecar/
 * - both fresh -> no-op (one node startup + a few small file reads)
 *
 * Usage:
 *   node scripts/ensure-deps.mjs            # root + sidecar
 *   node scripts/ensure-deps.mjs sidecar    # sidecar only
 *
 * Skips entirely when `HELMOR_SKIP_DEPS_CHECK=1` or `CI` is set (CI installs
 * explicitly with --frozen-lockfile).
 */
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const STAMP_NAME = ".helmor-deps-stamp";

/** Files whose content decides whether an install is needed. */
export function rootInputs(repoRoot) {
	const files = [join(repoRoot, "package.json"), join(repoRoot, "bun.lock")];
	for (const group of ["apps", "packages"]) {
		const appsDir = join(repoRoot, group);
		if (existsSync(appsDir)) {
			for (const name of readdirSync(appsDir).sort()) {
				const manifest = join(appsDir, name, "package.json");
				if (existsSync(manifest)) files.push(manifest);
			}
		}
	}
	return files;
}

export function sidecarInputs(repoRoot) {
	const dir = join(repoRoot, "sidecar");
	return [join(dir, "package.json"), join(dir, "bun.lock")];
}

export function hashInputs(files) {
	const hash = createHash("sha256");
	for (const file of files) {
		hash.update(file);
		hash.update("\0");
		hash.update(existsSync(file) ? readFileSync(file) : "<missing>");
		hash.update("\0");
	}
	return hash.digest("hex");
}

/** "missing" | "stale" | "fresh" for an install dir. */
export function depsState(installDir, expectedHash) {
	const nodeModules = join(installDir, "node_modules");
	if (!existsSync(nodeModules)) return "missing";
	const stamp = join(nodeModules, STAMP_NAME);
	if (!existsSync(stamp)) return "stale";
	return readFileSync(stamp, "utf8").trim() === expectedHash
		? "fresh"
		: "stale";
}

export function writeStamp(installDir, hash) {
	const nodeModules = join(installDir, "node_modules");
	mkdirSync(nodeModules, { recursive: true });
	writeFileSync(join(nodeModules, STAMP_NAME), `${hash}\n`);
}

function install(cwd, label, reason) {
	console.log(`[ensure-deps] ${label} deps ${reason} — running bun install`);
	execSync("bun install", { cwd, stdio: "inherit" });
}

export function ensureDeps(repoRoot, { scope = "all" } = {}) {
	const sidecarDir = join(repoRoot, "sidecar");
	const sidecarHash = hashInputs(sidecarInputs(repoRoot));
	let rootInstalled = false;

	if (scope === "all") {
		const rootHash = hashInputs(rootInputs(repoRoot));
		const state = depsState(repoRoot, rootHash);
		if (state !== "fresh") {
			install(repoRoot, "root", state);
			rootInstalled = true;
			// bun.lock may be rewritten by the install; stamp what's on disk now.
			writeStamp(repoRoot, hashInputs(rootInputs(repoRoot)));
		}
	}

	const sidecarState = depsState(sidecarDir, sidecarHash);
	if (sidecarState !== "fresh") {
		// Root postinstall already ran `bun install` in sidecar/ — just stamp it.
		if (!(rootInstalled && existsSync(join(sidecarDir, "node_modules")))) {
			install(sidecarDir, "sidecar", sidecarState);
		}
		writeStamp(sidecarDir, hashInputs(sidecarInputs(repoRoot)));
	}
}

const isMain =
	process.argv[1] &&
	resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
	if (process.env.HELMOR_SKIP_DEPS_CHECK === "1" || process.env.CI) {
		process.exit(0);
	}
	const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
	const scope = process.argv[2] === "sidecar" ? "sidecar" : "all";
	try {
		ensureDeps(repoRoot, { scope });
	} catch (error) {
		console.error(`[ensure-deps] install failed: ${error.message}`);
		process.exit(1);
	}
}
