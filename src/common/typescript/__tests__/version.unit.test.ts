import { describe, it } from "vitest";

import { parseVersion } from "../version.ts";

describe(parseVersion, () => {
	it("parses a stable version", ({ expect }) => {
		expect(parseVersion("5.9.3")).toBe(5_009_003);
	});

	it("ignores a prerelease suffix", ({ expect }) => {
		expect(parseVersion("7.1.0-beta")).toBe(7_001_000);
	});

	it("orders multi-digit major versions correctly", ({ expect }) => {
		expect(parseVersion("10.0.0")).toBeGreaterThan(parseVersion("7.1.0"));
	});

	it("returns NaN for malformed versions", ({ expect }) => {
		expect(Number.isNaN(parseVersion("not-a-version"))).toBe(true);
	});
});
