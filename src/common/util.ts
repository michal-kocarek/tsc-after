import * as util from "node:util";

import { cliArgsOptions } from "./constants.ts";
import { parseCopyEntry } from "./copy.ts";
import { isNodeErrorOf, UserError } from "./errors.ts";
import { escapeControlCharacters } from "./paths.ts";
import { parseVersion, WATCH_MIN_NODE_VERSION } from "./typescript/version.ts";

const EXIT_CODE_ERROR = 1;
const EXIT_CODE_INVALID_ARGUMENTS = 2;

/**
 * `util.styleText()` exists only from Node.js 20.12 / 21.7; older versions get plain text.
 */
export const styleText: typeof util.styleText =
	// eslint-disable-next-line n/no-unsupported-features/node-builtins -- Feature-detected right here.
	"styleText" in util ? util.styleText : (_format, text) => text;

/**
 * Print given messages to stdout (joined by spaces).
 */
export function print(...messages: string[]) {
	// eslint-disable-next-line no-console -- This helper is the CLI's output boundary.
	console.log(messages.join(" "));
}

/**
 * Print given messages to stderr (joined by spaces).
 *
 * If status code is still zero, it's set to one.
 */
export function printError(...messages: string[]): void {
	// eslint-disable-next-line no-console -- This helper is the CLI's error output boundary.
	console.error(
		styleText("red", `error: ${escapeControlCharacters(messages.join(" "))}`),
	);

	if ((process.exitCode ?? 0) === 0) {
		process.exitCode = EXIT_CODE_ERROR;
	}
}

/**
 * Throws when the running Node.js is older than the watch-mode minimum.
 */
export function assertWatchSupported(nodeVersion: string): void {
	if (parseVersion(nodeVersion) < WATCH_MIN_NODE_VERSION) {
		throw new UserError(
			`Refusing to watch input files: '--watch' requires Node.js 20.19 or newer, found ${nodeVersion}.`,
		);
	}
}

export function formatStatusLine(
	message: string,
	{
		date,
		forceColor,
		isTTY,
		noColor,
	}: {
		date: Date;
		forceColor: boolean;
		isTTY: boolean;
		noColor: boolean;
	},
): string {
	const time = date.toLocaleTimeString();

	// TypeScript's default pretty mode: nonempty NO_COLOR disables it; nonempty FORCE_COLOR enables it; otherwise use TTY.
	const pretty = !noColor && (forceColor || isTTY);

	// Mimic behavior and format of `tsc --watch`
	return pretty
		? `[${styleText("gray", time)}] ${message}`
		: `${time} - ${message}`;
}

/**
 * Prints a watch status using TypeScript's timestamp and separator format.
 *
 * - If we detect we're in pretty mode, format looks like `[<time>] <message>`.
 * - Otherwise, format looks like `<time> - <message>`.
 * @see formatStatusLine
 */
export function printStatus(message: string): void {
	print(
		formatStatusLine(message, {
			date: new Date(),
			// eslint-disable-next-line n/no-process-env -- Entrypoint to read env variable
			forceColor: (process.env["FORCE_COLOR"] ?? "") !== "",
			isTTY: process.stdout.isTTY,
			// eslint-disable-next-line n/no-process-env -- Entrypoint to read env variable
			noColor: (process.env["NO_COLOR"] ?? "") !== "",
		}),
	);
}

/**
 * List of error codes that `util.parseArgs()` can throw
 * @see https://nodejs.org/docs/latest/api/errors.html#nodejs-error-codes
 */
const PARSE_ARGS_ERROR_CODES = [
	"ERR_PARSE_ARGS_UNKNOWN_OPTION",
	"ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL",
	"ERR_PARSE_ARGS_INVALID_OPTION_VALUE",
] as const;

export type ParsedCliArgs = ReturnType<typeof parseArgs>;

export function parseArgs(args: string[]) {
	const parsed = parseNodeArgs(args);

	if (parsed.values.watch && parsed.values.dry) {
		throw invalidArgument(
			"Option '--watch' cannot be specified with option '--dry'.",
		);
	}

	if (parsed.values.noClean && parsed.values.copy.length === 0) {
		throw invalidArgument(
			"Option '--noClean' cannot be specified without specifying option '--copy'.",
		);
	}

	const copyEntries = parsed.values.copy.map((value) => {
		const entry = parseCopyEntry(value);

		if (entry === undefined) {
			throw invalidArgument(
				`Option '--copy' expects '<source>:<destination>', got '${value}'.`,
			);
		}

		return entry;
	});

	return { ...parsed, copyEntries };
}

function invalidArgument(message: string): UserError {
	process.exitCode = EXIT_CODE_INVALID_ARGUMENTS;
	return new UserError(message);
}

function isParseArgsError(error: unknown): error is TypeError {
	return PARSE_ARGS_ERROR_CODES.some((code) =>
		isNodeErrorOf(error, TypeError, code),
	);
}

function parseNodeArgs(args: string[]) {
	try {
		// Node.js 16.19 / 18.11 added `default` to `util.parseArgs()`, which sets the `engines.node` floor.
		// eslint-disable-next-line n/no-unsupported-features/node-builtins -- Experimental there, but behaves the same.
		return util.parseArgs({ args, options: cliArgsOptions });
	} catch (error) {
		if (isParseArgsError(error)) {
			throw invalidArgument(
				error.message.endsWith(".") ? error.message : `${error.message}.`,
			);
		}

		throw error;
	}
}
