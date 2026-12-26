import { describe, expect, it } from "vitest";
import { formatBytes, formatTimeUntil, planLimitTone } from "./format";

const GB = 1024 ** 3;

describe("formatBytes", () => {
	it("keeps one decimal below 10 GB and none above", () => {
		expect(formatBytes(1.84 * GB)).toBe("1.8 GB");
		expect(formatBytes(24.4 * GB)).toBe("24 GB");
	});

	it("falls back to MB under 1 GB", () => {
		expect(formatBytes(320 * 1024 ** 2)).toBe("320 MB");
		expect(formatBytes(0)).toBe("0 MB");
	});
});

describe("formatTimeUntil", () => {
	const now = 1_000_000_000_000;
	const inMinutes = (m: number) => now / 1000 + m * 60;

	it("formats minutes, hours and days compactly", () => {
		expect(formatTimeUntil(inMinutes(48), now)).toBe("48m");
		expect(formatTimeUntil(inMinutes(130), now)).toBe("2h 10m");
		expect(formatTimeUntil(inMinutes(120), now)).toBe("2h");
		expect(formatTimeUntil(inMinutes(76 * 60), now)).toBe("3d 4h");
	});

	it("returns null once the reset time has passed", () => {
		expect(formatTimeUntil(inMinutes(-5), now)).toBeNull();
		expect(formatTimeUntil(inMinutes(0), now)).toBeNull();
	});
});

it.each([
	[100, "default"],
	[51, "default"],
	[50, "warning"],
	[21, "warning"],
	[20, "danger"],
	[0, "danger"],
] as const)("uses the appropriate plan color at %i%% remaining", (left, tone) => {
	expect(planLimitTone(left)).toBe(tone);
});
