import { stripVTControlCharacters } from "node:util";
import { describe, it, vi } from "vitest";

import {
	assertWatchSupported,
	formatStatusLine,
	parseArgs,
	printError,
	printStatus,
	styleText,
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
	const afternoonTime = afternoon.toLocaleTimeString();

	it("uses the runtime's locale when formatting piped output", ({ expect }) => {
		expect(
			formatStatusLine("Watching.", {
				date: afternoon,
				forceColor: false,
				isTTY: false,
				noColor: false,
			}),
		).toBe(`${afternoonTime} - Watching.`);
	});

	it("brackets and grays the time on a TTY", ({ expect }) => {
		expect(
			formatStatusLine("Watching.", {
				date: afternoon,
				forceColor: false,
				isTTY: true,
				noColor: false,
			}),
		).toBe(`[${styleText("gray", afternoonTime)}] Watching.`);
	});

	it("uses pretty formatting when color is forced for piped output", ({
		expect,
	}) => {
		expect(
			formatStatusLine("Watching.", {
				date: afternoon,
				forceColor: true,
				isTTY: false,
				noColor: false,
			}),
		).toBe(`[${styleText("gray", afternoonTime)}] Watching.`);
	});

	it("does not enable pretty formatting when color flags are false", ({
		expect,
	}) => {
		expect(
			formatStatusLine("Done.", {
				date: morning,
				forceColor: false,
				isTTY: false,
				noColor: false,
			}),
		).toBe(`${morning.toLocaleTimeString()} - Done.`);

		expect(
			formatStatusLine("Done.", {
				date: morning,
				forceColor: false,
				isTTY: true,
				noColor: false,
			}),
		).toBe(`[${styleText("gray", morning.toLocaleTimeString())}] Done.`);
	});

	it("lets NO_COLOR take precedence over FORCE_COLOR and TTY", ({ expect }) => {
		expect(
			formatStatusLine("Watching.", {
				date: afternoon,
				forceColor: true,
				isTTY: true,
				noColor: true,
			}),
		).toBe(`${afternoonTime} - Watching.`);
	});
});

describe(printStatus, { concurrent: false }, () => {
	const prettyStatusLine = /^\[[^\n\r\]]+\] Watching\.$/v;
	const plainStatusLine = /^[^\n\r]+ - Watching\.$/v;

	function setOutputEnvironment({
		forceColor,
		isTTY,
		noColor,
		nodeDisableColors,
	}: {
		forceColor: string | undefined;
		isTTY: boolean;
		noColor: string | undefined;
		nodeDisableColors: string | undefined;
	}): void {
		vi.stubEnv("FORCE_COLOR", forceColor);
		vi.stubEnv("NO_COLOR", noColor);
		vi.stubEnv("NODE_DISABLE_COLORS", nodeDisableColors);
		vi.stubGlobal("process", {
			...originalProcess,
			stdout: { isTTY },
		});
	}

	function captureStatusLine() {
		using log = vi.spyOn(console, "log").mockReturnValue();

		printStatus("Watching.");

		return {
			callCount: log.mock.calls.length,
			line: stripVTControlCharacters(String(log.mock.calls[0]?.[0])),
		};
	}

	it("prints one plain timestamped line for unforced piped output", ({
		expect,
	}) => {
		setOutputEnvironment({
			forceColor: undefined,
			isTTY: false,
			noColor: undefined,
			nodeDisableColors: undefined,
		});

		const output = captureStatusLine();

		expect(output.callCount).toBe(1);
		expect(output.line).toMatch(plainStatusLine);
	});

	it("uses pretty formatting when color is forced for piped output", ({
		expect,
	}) => {
		setOutputEnvironment({
			forceColor: "1",
			isTTY: false,
			noColor: undefined,
			nodeDisableColors: undefined,
		});

		expect(captureStatusLine().line).toMatch(prettyStatusLine);
	});

	it("uses pretty formatting when FORCE_COLOR is 0", ({ expect }) => {
		setOutputEnvironment({
			forceColor: "0",
			isTTY: false,
			noColor: undefined,
			nodeDisableColors: undefined,
		});

		expect(captureStatusLine().line).toMatch(prettyStatusLine);
	});

	it("lets NO_COLOR override FORCE_COLOR for piped output", ({ expect }) => {
		setOutputEnvironment({
			forceColor: "1",
			isTTY: false,
			noColor: "1",
			nodeDisableColors: undefined,
		});

		expect(captureStatusLine().line).toMatch(plainStatusLine);
	});

	it("keeps pretty formatting for a TTY when NODE_DISABLE_COLORS is set", ({
		expect,
	}) => {
		setOutputEnvironment({
			forceColor: undefined,
			isTTY: true,
			noColor: undefined,
			nodeDisableColors: "1",
		});

		expect(captureStatusLine().line).toMatch(prettyStatusLine);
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
