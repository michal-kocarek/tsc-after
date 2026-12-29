import type { TestContext } from "vitest";

import { execa } from "execa";
import { createRequire } from "node:module";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
import { stripVTControlCharacters } from "node:util";

import { repositoryRoot } from "./project.ts";

export const CLEAN_MODES = [
	{ args: [], mode: "normal" },
	{ args: ["--dry"], mode: "dry" },
] as const;

const require = createRequire(import.meta.url);
const tscPath = join(
	dirname(require.resolve("typescript/package.json")),
	"bin/tsc",
);
const tscAfterSourcePath = resolve(repositoryRoot, "src/cli.ts");
const tscAfterBundlePath = resolve(repositoryRoot, "bin/tsc-after.js");
const WAIT_FOR_LINE_TIMEOUT_MS = 15_000;
const STATUS_TIME_FORMATTER = new Intl.DateTimeFormat(undefined, {
	hour: "numeric",
	minute: "numeric",
	second: "numeric",
});
const STATUS_TIME_PATTERN = [
	...new Set(
		Array.from({ length: 24 }, (_, hour) =>
			STATUS_TIME_FORMATTER.formatToParts(new Date(2026, 0, 2, hour, 6, 9))
				.map((part) =>
					part.type === "hour" ||
					part.type === "minute" ||
					part.type === "second"
						? "\\p{N}{1,2}"
						: escapeRegExp(part.value),
				)
				.join(""),
		),
	),
].join("|");
const STATUS_TIMESTAMP = new RegExp(
	`^(?:\\[(?:${STATUS_TIME_PATTERN})\\] |(?:${STATUS_TIME_PATTERN}) - )`,
	"v",
);
const TS_EMITTED_FILE_PREFIX = "TSFILE:";
const STACK_TRACE_MARKER = "    at ";

export interface TscAfterProcess {
	readonly hasExited: boolean;
	kill(signal: NodeJS.Signals): Promise<{
		exitCode: number | undefined;
		signal: string | undefined;
	}>;
	/** Normalized stdout and stderr lines in arrival order. */
	readonly lines: readonly string[];
	/** Raw stdout and stderr lines in arrival order, including color codes. */
	readonly rawLines: readonly string[];
	/** Resolves with the first line at or after `fromIndex` that matches; rejects on timeout. */
	waitForLine(
		matcher: LineMatcher,
		options?: { fromIndex?: number; timeout?: number },
	): Promise<{ index: number; line: string }>;
}

type LineMatcher = ((line: string) => boolean) | RegExp | string;

interface RunOptions {
	allowFailure?: boolean;
	cwd?: string;
}

interface StartOptions {
	cwd?: string;
	env?: Record<string, string | undefined>;
	onTestFinished: TestContext["onTestFinished"];
}

export function cliOutcome(result: { exitCode?: number; stderr: string }): {
	exitCode: number | undefined;
	hasStackTrace: boolean;
	stderr: string;
} {
	return {
		exitCode: result.exitCode,
		hasStackTrace: result.stderr.includes(STACK_TRACE_MARKER),
		stderr: result.stderr,
	};
}

export async function listEmittedFiles(
	projectDir: string,
	args: readonly string[] = [],
	projectPath: string = projectDir,
): Promise<string[]> {
	const result = await runTsc(
		["--project", projectPath, "--listEmittedFiles", ...args],
		{ allowFailure: true, cwd: projectDir },
	);
	const emittedFileNames = result.stdout
		.split("\n")
		.filter((line) => line.startsWith(TS_EMITTED_FILE_PREFIX))
		.map((line) => line.slice(TS_EMITTED_FILE_PREFIX.length).trim())
		.map((fileName) => relative(projectDir, fileName).split(sep).join("/"));

	return emittedFileNames.sort();
}

export function runTsc(args: readonly string[], opts: RunOptions = {}) {
	return execa(tscPath, args, {
		...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
		node: true,
		nodePath: getNodeExecutable(),
		reject: !(opts.allowFailure ?? false),
	});
}

export async function runTscAfter(
	args: readonly string[],
	opts: RunOptions = {},
) {
	const command = resolveTscAfterCommand(args);
	const result = await execa(command.file, command.args, {
		...command.options,
		...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
		reject: !(opts.allowFailure ?? false),
	});

	result.stdout = stripVTControlCharacters(result.stdout);
	result.stderr = stripVTControlCharacters(result.stderr);

	return result;
}

/**
 * Starts `tsc-after` without waiting for it to end.
 * The process is always killed when the test finishes.
 */
export function startTscAfter(
	args: readonly string[],
	opts: StartOptions,
): TscAfterProcess {
	const command = resolveTscAfterCommand(args);
	const subprocess = execa(command.file, command.args, {
		...command.options,
		buffer: false,
		...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
		env: { ...command.options.env, ...opts.env },
		reject: false,
	});
	const lines: string[] = [];
	const rawLines: string[] = [];
	const listeners = new Set<() => void>();
	let exited = false;

	for (const stream of [subprocess.stdout, subprocess.stderr]) {
		let partial = "";
		stream.setEncoding("utf8");
		stream.on("data", (chunk: string) => {
			const parts = (partial + chunk).split(/\r?\n/v);
			partial = parts.pop() ?? "";
			for (const part of parts) {
				rawLines.push(part);
				lines.push(normalizeLine(part));
			}
			for (const listener of listeners) {
				listener();
			}
		});
	}

	const result = (async () => {
		const { exitCode, signal } = await subprocess;
		exited = true;
		return { exitCode, signal };
	})();

	opts.onTestFinished(async () => {
		if (!exited) {
			subprocess.kill("SIGKILL");
		}
		await result;
	});

	return {
		get hasExited() {
			return exited;
		},
		async kill(signal) {
			subprocess.kill(signal);
			return result;
		},
		get lines() {
			return lines;
		},
		get rawLines() {
			return rawLines;
		},
		waitForLine(
			matcher,
			{ fromIndex = 0, timeout = WAIT_FOR_LINE_TIMEOUT_MS } = {},
		) {
			const find = () => {
				const index = lines.findIndex(
					(line, lineIndex) => lineIndex >= fromIndex && matches(matcher, line),
				);
				return index === -1 ? undefined : { index, line: lines[index] ?? "" };
			};

			return new Promise((resolvePromise, reject) => {
				const check = () => {
					const found = find();
					if (found !== undefined) {
						cleanup();
						resolvePromise(found);
					}
				};
				const timer = setTimeout(() => {
					cleanup();
					reject(
						new Error(
							`Timed out waiting for ${String(matcher)}; output so far:\n${lines.join("\n")}`,
						),
					);
				}, timeout);
				const cleanup = () => {
					clearTimeout(timer);
					listeners.delete(check);
				};
				listeners.add(check);
				check();
			});
		},
	};
}

export function withCleanModes<T extends object>(
	rows: readonly T[],
): ((typeof CLEAN_MODES)[number] & T)[] {
	return rows.flatMap((row) =>
		CLEAN_MODES.map((cleanMode) => ({ ...row, ...cleanMode })),
	);
}

function escapeRegExp(text: string): string {
	return Array.from(text, (character) => {
		const codePoint = character.codePointAt(0);
		return codePoint === undefined ? "" : `\\u{${codePoint.toString(16)}}`;
	}).join("");
}

function getNodeExecutable() {
	// eslint-disable-next-line n/no-process-env -- CLI runtime override.
	const nodeExecutable = process.env["TSC_AFTER_NODE_EXECUTABLE"];
	if (nodeExecutable === undefined) {
		return process.execPath;
	}
	if (
		!isAbsolute(nodeExecutable) ||
		!/^node(?:\.exe)?$/iv.test(basename(nodeExecutable)) ||
		nodeExecutable.includes("\0")
	) {
		throw new Error(
			"TSC_AFTER_NODE_EXECUTABLE must be an absolute path to node or node.exe.",
		);
	}
	return nodeExecutable;
}

function matches(matcher: LineMatcher, line: string): boolean {
	return typeof matcher === "function"
		? matcher(line)
		: matcher instanceof RegExp
			? matcher.test(line)
			: line === matcher;
}

/** Picks source or the built bundle for the selected Node executable. */
function resolveTscAfterCommand(
	args: readonly string[],
	nodeExecutable = getNodeExecutable(),
) {
	const env = { FORCE_COLOR: undefined, NO_COLOR: "1" };

	// Run source under Vitest's Node for subprocess coverage; overrides may not support TypeScript.
	return nodeExecutable === process.execPath
		? {
				args,
				file: tscAfterSourcePath,
				options: { env, node: true, nodePath: nodeExecutable },
			}
		: {
				args,
				file: tscAfterBundlePath,
				options: { env, node: true, nodePath: nodeExecutable },
			};
}

/** Strips color codes and the leading status timestamp, so assertions don't depend on the time. */
function normalizeLine(line: string): string {
	return stripVTControlCharacters(line).replace(STATUS_TIMESTAMP, "");
}
