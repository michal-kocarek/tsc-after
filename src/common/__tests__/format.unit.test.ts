import { describe, it } from "vitest";

import { formatCount, formatSeconds } from "../format.ts";

describe(formatCount, () => {
	it("formats zero, singular, and plural counts", ({ expect }) => {
		const labels = { plural: "files", singular: "file" };

		expect(formatCount(0, labels)).toBe("0 files");
		expect(formatCount(1, labels)).toBe("1 file");
		expect(formatCount(2, labels)).toBe("2 files");
	});

	it("rounds the displayed count but selects its label from the original", ({
		expect,
	}) => {
		expect(formatCount(1.4, { plural: "entries", singular: "entry" })).toBe(
			"1 entries",
		);
	});
});

describe(formatSeconds, () => {
	it("formats zero, singular, plural, and fractional seconds", ({ expect }) => {
		expect(formatSeconds(0)).toBe("0 seconds");
		expect(formatSeconds(1000)).toBe("1 second");
		expect(formatSeconds(2000)).toBe("2 seconds");
		expect(formatSeconds(1500)).toBe("1.5 seconds");
	});
});
