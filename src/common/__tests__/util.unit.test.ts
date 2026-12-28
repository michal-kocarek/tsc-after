import { stripVTControlCharacters } from "node:util";
import { describe, it, vi } from "vitest";

import {
	assertWatchSupported,
	formatStatusLine,
	parseArgs,
	printError,
	printStatus,
} from "../util.ts";

const originalProcess = process;

describe(parseArgs, () => {
	it("parses -p as an alias for --project", ({ expect }) => {
		const longOption = parseArgs(["--project", "custom.json"]);
		const shortOption = parseArgs(["-p", "custom.json"]);

		expect(shortOption).toStrictEqual(longOption);
		expect(shortOption.values.project).toBe("custom.json");
	});

	it("parses -h as an alias for --help", ({ expect }) => {
		const longOption = parseArgs(["--help"]);
		const shortOption = parseArgs(["-h"]);

		expect(shortOption).toStrictEqual(longOption);
		expect(shortOption.values.help).toBe(true);
	});

	it("parses -d as an alias for --dry", ({ expect }) => {
		const longOption = parseArgs(["--dry"]);
		const shortOption = parseArgs(["-d"]);

		expect(shortOption).toStrictEqual(longOption);
		expect(shortOption.values.dry).toBe(true);
	});

	it("parses repeatable --copy options", ({ expect }) => {
		const parsed = parseArgs([
			"--copy",
			"src/one.json:one.json",
			"--copy",
			"src/two.json:two.json",
		]);

		expect(parsed.values.copy).toStrictEqual([
			"src/one.json:one.json",
			"src/two.json:two.json",
		]);
		expect(parsed.copyEntries).toStrictEqual([
			{ destination: "one.json", source: "src/one.json" },
			{ destination: "two.json", source: "src/two.json" },
		]);
	});

	it("parses -w as an alias for --watch", ({ expect }) => {
		const longOption = parseArgs(["--watch"]);
		const shortOption = parseArgs(["-w"]);

		expect(shortOption).toStrictEqual(longOption);
		expect(shortOption.values.watch).toBe(true);
		expect(parseArgs([]).values.watch).toBe(false);
	});

	it("rejects --watch with --dry", ({ expect }) => {
		const originalExitCode = originalProcess.exitCode;
		vi.stubGlobal("process", { ...originalProcess });

		expect(() => parseArgs(["--watch", "--dry"])).toThrow(
			"Option '--watch' cannot be specified with option '--dry'.",
		);
		expect(process.exitCode).toBe(2);
		expect(originalProcess.exitCode).toBe(originalExitCode);
	});

	it("accepts --watch with --noClean and --copy", ({ expect }) => {
		const parsed = parseArgs(["--watch", "--noClean", "--copy", "x:y"]);

		expect(parsed.values.watch).toBe(true);
		expect(parsed.copyEntries).toStrictEqual([
			{ destination: "y", source: "x" },
		]);
	});

	it("rejects --noClean without --copy", ({ expect }) => {
		const originalExitCode = originalProcess.exitCode;
		vi.stubGlobal("process", { ...originalProcess });

		expect(() => parseArgs(["--noClean"])).toThrow(
			"Option '--noClean' cannot be specified without specifying option '--copy'.",
		);
		expect(process.exitCode).toBe(2);
		expect(originalProcess.exitCode).toBe(originalExitCode);
	});

	it("rejects malformed --copy values", ({ expect }) => {
		const originalExitCode = originalProcess.exitCode;
		vi.stubGlobal("process", { ...originalProcess });

		expect(() => parseArgs(["--copy", "src/file.json"])).toThrow(
			"Option '--copy' expects '<source>:<destination>', got 'src/file.json'.",
		);
		expect(process.exitCode).toBe(2);
		expect(originalProcess.exitCode).toBe(originalExitCode);
	});

	it("sets the exit code when argument parsing fails", ({ expect }) => {
		const originalExitCode = originalProcess.exitCode;
		vi.stubGlobal("process", { ...originalProcess });

		expect(() => parseArgs(["--unknown"])).toThrow(
			"Unknown option '--unknown'.",
		);
		expect(process.exitCode).toBe(2);
		expect(originalProcess.exitCode).toBe(originalExitCode);
	});
});

describe(assertWatchSupported, () => {
	it.for(["20.18.3", "18.20.0", "19.9.9"])(
		"refuses Node.js %s",
		(version, { expect }) => {
			expect(() => {
				assertWatchSupported(version);
			}).toThrow(
				`Refusing to watch input files: '--watch' requires Node.js 20.19 or newer, found ${version}.`,
			);
		},
	);

	it.for(["20.19.0", "21.0.0", "22.0.0"])(
		"accepts Node.js %s",
		(version, { expect }) => {
			expect(() => {
				assertWatchSupported(version);
			}).not.toThrow();
		},
	);
});

describe(formatStatusLine, () => {
	const afternoon = new Date(2026, 0, 2, 19, 39, 23);
	const morning = new Date(2026, 0, 2, 7, 5, 9);

	it("separates the time with a dash when not a TTY", ({ expect }) => {
		expect(
			formatStatusLine("Watching.", { date: afternoon, isTTY: false }),
		).toBe("07:39:23 PM - Watching.");
	});

	it("zero-pads the time", ({ expect }) => {
		expect(formatStatusLine("Done.", { date: morning, isTTY: false })).toBe(
			"07:05:09 AM - Done.",
		);
	});

	it("brackets the time on a TTY and leaves the message unstyled", ({
		expect,
	}) => {
		const line = formatStatusLine("Watching.", {
			date: afternoon,
			isTTY: true,
		});

		expect(stripVTControlCharacters(line)).toBe("[07:39:23 PM] Watching.");
		expect(line.endsWith("] Watching.")).toBe(true);
		expect(line.startsWith("[")).toBe(true);
	});
});

describe(printStatus, () => {
	it("prints exactly one timestamped line", ({ expect }) => {
		using log = vi.spyOn(console, "log").mockReturnValue();

		printStatus("Watching.");

		expect(log).toHaveBeenCalledTimes(1);
		expect(stripVTControlCharacters(String(log.mock.calls[0]?.[0]))).toMatch(
			/^(?:\[\d{2}:\d{2}:\d{2} [AP]M\]|\d{2}:\d{2}:\d{2} [AP]M -) Watching\.$/v,
		);
	});
});

describe(printError, () => {
	it("escapes control characters before printing errors", ({ expect }) => {
		const originalExitCode = originalProcess.exitCode;
		vi.stubGlobal("process", { ...originalProcess });
		using error = vi.spyOn(console, "error").mockReturnValue();

		printError("bad\n::warning::forged");

		expect(error.mock.calls[0]?.[0]).toContain(
			"error: bad\\n::warning::forged",
		);
		expect(error.mock.calls[0]?.[0]).not.toContain("bad\n::warning::forged");
		expect(process.exitCode).toBe(1);
		expect(originalProcess.exitCode).toBe(originalExitCode);
	});
});
