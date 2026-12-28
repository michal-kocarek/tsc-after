import type { ParseArgsOptionsConfig } from "node:util";

export const binName = "tsc-after";

/** Quiet period before a watch cycle starts, as `tsc --watch` uses. */
export const WATCH_DEBOUNCE_MS = 250;

/** Caps how long a steady stream of events can postpone a watch cycle. */
export const WATCH_MAX_DELAY_MS = 5000;

/**
 * Minimum time between the first and the confirming plan of a removal, so a
 * delete-and-restore during a compilation doesn't cost the output (ADR-0001).
 */
export const WATCH_CONFIRM_DELAY_MS = 2000;

/** Covers file systems that store modified and change times in whole seconds. */
export const WATCH_MTIME_MARGIN_MS = 1000;

/** Consecutive discarded plans before reporting that changes don't settle. */
export const WATCH_MAX_DISCARDED_PLANS = 5;

/** Consecutive cycles that changed files before throttling a self-triggered loop. */
export const WATCH_MAX_CHANGING_CYCLES = 5;

/** Consecutive follow-up cycles that changed nothing before stopping them. */
export const WATCH_MAX_FOLLOW_UPS = 5;

/** Timestamps further ahead than this are reported and never scheduled. */
export const WATCH_MAX_FUTURE_SKEW_MS = 60_000;

/** Oldest Node.js release on which Chokidar's watching was verified (ADR-0004). */
export const WATCH_MIN_NODE_VERSION = "20.19.0";

export const cliArgsOptions = {
	// NOTE: Argument names MUST use camelCase notation (to mimic `tsc` arguments convention)

	/* eslint-disable perfectionist/sort-objects */
	help: {
		default: false,
		helpDescription: "Print this message.",
		short: "h",
		type: "boolean",
	},
	version: {
		default: false,
		helpDescription: "Print the version.",
		type: "boolean",
	},
	project: {
		default: "tsconfig.json",
		helpDescription:
			"Use the project given the path to its configuration file, or to a directory with a 'tsconfig.json'.",
		short: "p",
		type: "string",
	},
	noClean: {
		default: false,
		helpDescription: "Skip cleanup and only run '--copy'.",
		type: "boolean",
	},
	copy: {
		default: [],
		helpDescription:
			"Copy a file, or the files in a directory, to a path relative to 'outDir', given as '<source>:<destination>'.",
		multiple: true,
		type: "string",
	},
	dry: {
		default: false,
		helpDescription: "Preview removals and copies without changing files.",
		short: "d",
		type: "boolean",
	},
	watch: {
		default: false,
		helpDescription: "Watch input files.",
		short: "w",
		type: "boolean",
	},
	verbose: {
		default: false,
		helpDescription: "Enable verbose logging.",
		type: "boolean",
	},
	/* eslint-enable perfectionist/sort-objects */
} as const satisfies ParseArgsOptionsConfig &
	Record<string, { helpDescription: string }>;
