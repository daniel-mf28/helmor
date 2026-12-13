import { describe, expect, test } from "bun:test";
import {
	claudeCodeArchivePlan,
	codexArchivePlan,
	ghArchivePlan,
	llamaArchivePlan,
	resolveVendorTarget,
	targetInfoForArch,
} from "./vendor-platform.ts";

describe("vendor platform boundary", () => {
	test("keeps current macOS target metadata unchanged", () => {
		expect(targetInfoForArch("arm64")).toEqual({
			os: "darwin",
			arch: "arm64",
			claudeCodePkg: "@anthropic-ai/claude-code-darwin-arm64",
			claudeCodeNpmSuffix: "darwin-arm64",
			codexPkg: "@openai/codex-darwin-arm64",
			codexTriple: "aarch64-apple-darwin",
			codexNpmSuffix: "darwin-arm64",
			ghArch: "arm64",
		});
		expect(targetInfoForArch("x64")).toEqual({
			os: "darwin",
			arch: "x64",
			claudeCodePkg: "@anthropic-ai/claude-code-darwin-x64",
			claudeCodeNpmSuffix: "darwin-x64",
			codexPkg: "@openai/codex-darwin-x64",
			codexTriple: "x86_64-apple-darwin",
			codexNpmSuffix: "darwin-x64",
			ghArch: "amd64",
		});
	});

	test("honors target triple overrides before host arch", () => {
		expect(
			resolveVendorTarget({
				hostPlatform: "darwin",
				hostArch: "arm64",
				env: { TAURI_TARGET_TRIPLE: "x86_64-apple-darwin" },
			}),
		).toEqual(targetInfoForArch("x64"));
		expect(
			resolveVendorTarget({
				hostPlatform: "darwin",
				hostArch: "x64",
				env: { TAURI_ENV_TARGET_TRIPLE: "aarch64-apple-darwin" },
			}),
		).toEqual(targetInfoForArch("arm64"));
	});

	test("keeps non-macOS and unsupported targets out of vendor staging", () => {
		expect(() =>
			resolveVendorTarget({ hostPlatform: "linux", hostArch: "x64", env: {} }),
		).toThrow("Helmor only builds on macOS");
		expect(() =>
			resolveVendorTarget({
				hostPlatform: "darwin",
				hostArch: "arm64",
				env: { TAURI_TARGET_TRIPLE: "x86_64-pc-windows-msvc" },
			}),
		).toThrow("unsupported TAURI_TARGET_TRIPLE for macOS");
	});

	test("resolves Windows x64 to the win32 vendor target", () => {
		const target = resolveVendorTarget({
			hostPlatform: "win32",
			hostArch: "x64",
			env: {},
		});
		expect(target.os).toBe("windows");
		expect(target.arch).toBe("x64");
		expect(target.claudeCodePkg).toBe("@anthropic-ai/claude-code-win32-x64");
		expect(target.codexPkg).toBe("@openai/codex-win32-x64");
		expect(target.codexTriple).toBe("x86_64-pc-windows-msvc");
		expect(ghArchivePlan(target).archiveName).toBe(
			"gh_2.95.0_windows_amd64.zip",
		);
		expect(llamaArchivePlan(target).archiveName).toBe(
			"llama-b13171-bin-win-cpu-x64.zip",
		);
		expect(() =>
			resolveVendorTarget({
				hostPlatform: "win32",
				hostArch: "arm64",
				env: {},
			}),
		).toThrow("unsupported Windows host arch");
	});

	test("keeps current arm64 vendor archive plans unchanged", () => {
		const target = targetInfoForArch("arm64");
		expect(ghArchivePlan(target)).toEqual({
			slug: "gh_2.95.0_macOS_arm64",
			archiveName: "gh_2.95.0_macOS_arm64.zip",
			url: "https://github.com/cli/cli/releases/download/v2.95.0/gh_2.95.0_macOS_arm64.zip",
			sha256:
				"3677f9c27965825f9c7d50395473c134edaea4b484373ef6b25de653570a0489",
		});
		expect(claudeCodeArchivePlan(target, "2.1.154")).toEqual({
			slug: "claude-code-darwin-arm64-2.1.154",
			archiveName: "claude-code-darwin-arm64-2.1.154.tgz",
			url: "https://registry.npmjs.org/@anthropic-ai/claude-code-darwin-arm64/-/claude-code-darwin-arm64-2.1.154.tgz",
			sha256:
				"2394afa765253caaac8cb030c7954650c4052b537aacc664c634d6397bed064a",
		});
		expect(codexArchivePlan(target, "0.134.0")).toEqual({
			slug: "codex-0.134.0-darwin-arm64",
			archiveName: "codex-0.134.0-darwin-arm64.tgz",
			url: "https://registry.npmjs.org/@openai/codex/-/codex-0.134.0-darwin-arm64.tgz",
			sha256:
				"82c8bd152cdfb8175fd03d1d18ac0f8cddce22a7e68164572c107f628b0d8b7c",
		});
		expect(llamaArchivePlan(target)).toEqual({
			slug: "llama-b13171-bin-macos-arm64",
			archiveName: "llama-b13171-bin-macos-arm64.tar.gz",
			url: "https://github.com/ggml-org/llama.cpp/releases/download/b13171/llama-b13171-bin-macos-arm64.tar.gz",
			sha256:
				"2aabc6be47f7287c30c734c6af2118a765b8e1db17bde84af3a34c134561d84b",
		});
	});

	test("keeps current x64 vendor archive plans unchanged", () => {
		const target = targetInfoForArch("x64");
		expect(ghArchivePlan(target).archiveName).toBe("gh_2.95.0_macOS_amd64.zip");
		expect(claudeCodeArchivePlan(target, "2.1.154").archiveName).toBe(
			"claude-code-darwin-x64-2.1.154.tgz",
		);
		expect(codexArchivePlan(target, "0.134.0").archiveName).toBe(
			"codex-0.134.0-darwin-x64.tgz",
		);
		expect(llamaArchivePlan(target).archiveName).toBe(
			"llama-b13171-bin-macos-x64.tar.gz",
		);
	});
});
