import { describe, expect, it } from "vitest";
import {
	PROJECT_COLOR_COUNT,
	projectColorIndex,
	projectColorVar,
} from "./project-color";

describe("projectColorIndex", () => {
	it("is stable for the same repo id", () => {
		expect(projectColorIndex("repo-abc")).toBe(projectColorIndex("repo-abc"));
	});

	it("always lands on a defined colour slot", () => {
		for (const id of ["", "a", "repo-1", "repo-2", "f3b1c2d4-0000-4a7e"]) {
			const index = projectColorIndex(id);
			expect(index).toBeGreaterThanOrEqual(1);
			expect(index).toBeLessThanOrEqual(PROJECT_COLOR_COUNT);
		}
	});

	it("spreads different repos over more than one colour", () => {
		const used = new Set(
			Array.from({ length: 24 }, (_, i) => projectColorIndex(`repo-${i}`)),
		);
		expect(used.size).toBeGreaterThan(3);
	});

	it("maps to the matching CSS variable", () => {
		expect(projectColorVar("repo-abc")).toBe(
			`var(--project-color-${projectColorIndex("repo-abc")})`,
		);
	});
});
