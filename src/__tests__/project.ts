import type { TestContext } from "vitest";

import { execa } from "execa";
import {
	cp,
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	readlink,
	writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

export const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
export const e2eDir = resolve(repositoryRoot, ".tmp/e2e");
export const SOURCE_FILE = "src/lib.ts";

// E2e projects live inside the repo, so tsc otherwise auto-includes its @types,
// which older supported TypeScript versions cannot parse.
export const ISOLATED_COMPILER_OPTIONS = { types: [] } as const;

const STACK_TRACE_MARKER = "    at ";

export const CLEAN_MODES = [
	{ args: [], mode: "normal" },
	{ args: ["--dry"], mode: "dry" },
] as const;

const require = createRequire(import.meta.url);
const simpleFixtureDir = resolve(
	repositoryRoot,
	"src/__tests__/fixtures/simple",
);
const tscPath = join(
	dirname(require.resolve("typescript/package.json")),
	"bin/tsc",
);
const tscAfterSourcePath = resolve(
	repositoryRoot,
	"src/entrypoints/tscAfter.ts",
);
const tscAfterBundlePath = resolve(repositoryRoot, "bin/tsc-after.js");
const WAIT_FOR_LINE_TIMEOUT_MS = 15_000;
// `[hh:mm:ss AM] ` on a terminal, `hh:mm:ss AM - ` otherwise; `\s` covers the narrow no-break space newer ICU emits.
const STATUS_TIMESTAMP =
	/^(?:\[\d{1,2}:\d{2}:\d{2}\s[AP]M\] |\d{1,2}:\d{2}:\d{2}\s[AP]M - )/v;
const TS_EMITTED_FILE_PREFIX = "TSFILE:"; // cspell:ignore TSFILE

export interface TscAfterProcess {
	readonly hasExited: boolean;
	kill(signal: NodeJS.Signals): Promise<{
		exitCode: number | undefined;
		signal: string | undefined;
	}>;
	/** Normalized stdout and stderr lines in arrival order. */
	readonly lines: readonly string[];
	/** Resolves with the first line at or after `fromIndex` that matches; rejects on timeout. */
	waitForLine(
		matcher: LineMatcher,
		options?: { fromIndex?: number; timeout?: number },
	): Promise<{ index: number; line: string }>;
}

type LineMatcher = ((line: string) => boolean) | RegExp | string;

interface ProjectOptions {
	fixtureDir?: string;
	prefix?: string;
}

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

export async function pathExists(filePath: string): Promise<boolean> {
	try {
		await lstat(filePath);
		return true;
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") {
			return false;
		}

		throw error;
	}
}

export async function readIfExists(
	filePath: string,
): Promise<string | undefined> {
	try {
		return await readFile(filePath, "utf8");
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") {
			return undefined;
		}

		throw error;
	}
}

export async function readTree(
	dirPath: string,
): Promise<Record<string, string>> {
	const entries = await readdir(dirPath, {
		recursive: true,
		withFileTypes: true,
	});
	const tree: Record<string, string> = {};

	for (const entry of entries) {
		const filePath = join(entry.parentPath, entry.name);
		const relativePath = relative(dirPath, filePath).split(sep).join("/");

		if (entry.isSymbolicLink()) {
			tree[relativePath] = `symlink:${await readlink(filePath)}`;
		} else if (entry.isFile()) {
			tree[relativePath] = await readFile(filePath, "utf8");
		}
	}

	return tree;
}

export function runTsc(args: readonly string[], opts: RunOptions = {}) {
	return execa(getNodeExecutable(), [tscPath, ...args], {
		...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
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
	const listeners = new Set<() => void>();
	let exited = false;

	for (const stream of [subprocess.stdout, subprocess.stderr]) {
		let partial = "";
		stream.setEncoding("utf8");
		stream.on("data", (chunk: string) => {
			const parts = (partial + chunk).split(/\r?\n/v);
			partial = parts.pop() ?? "";
			for (const part of parts) {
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

export function toPlatformSep(value: string): string {
	return value.replaceAll("/", sep);
}

export function withCleanModes<T extends object>(
	rows: readonly T[],
): ((typeof CLEAN_MODES)[number] & T)[] {
	return rows.flatMap((row) =>
		CLEAN_MODES.map((cleanMode) => ({ ...row, ...cleanMode })),
	);
}

export async function withProject<T>(
	task: TestContext["task"],
	callback: (projectDir: string) => Promise<T> | T,
	options: ProjectOptions = {},
): Promise<T> {
	const fullName = task.fullTestName.toLowerCase();

	const folderPrefix = [
		Math.round(Date.now() / 1000).toString(16),
		(fullName.length > 80
			? `${fullName.substring(0, 30)}_${fullName.substring(fullName.length - 49)}`
			: fullName
		)
			.replaceAll(/[^0-9_a-z]/gv, " ")
			.trim()
			.replaceAll(/\s+/gv, "-"),

		"",
	].join("-");

	await mkdir(e2eDir, { recursive: true });

	const projectDir = await mkdtemp(
		join(e2eDir, options.prefix ?? folderPrefix),
	);

	await cp(options.fixtureDir ?? simpleFixtureDir, projectDir, {
		recursive: true,
	});

	return callback(projectDir);
}

export async function writeJson(
	projectDir: string,
	relativePath: string,
	value: unknown,
): Promise<void> {
	const filePath = join(projectDir, relativePath);
	await mkdir(dirname(filePath), { recursive: true });
	await writeFile(filePath, JSON.stringify(value));
}

function getNodeExecutable() {
	// eslint-disable-next-line n/no-process-env -- CLI runtime override.
	return process.env["TSC_AFTER_NODE_EXECUTABLE"] ?? process.execPath;
}

function matches(matcher: LineMatcher, line: string): boolean {
	return typeof matcher === "function"
		? matcher(line)
		: matcher instanceof RegExp
			? matcher.test(line)
			: line === matcher;
}

/** Picks source or the built bundle; shared by one-shot and long-running runs. */
function resolveTscAfterCommand(args: readonly string[]) {
	const nodeExecutable = getNodeExecutable();
	const env = { FORCE_COLOR: undefined, NO_COLOR: "1" };

	// Run source under Vitest's Node for subprocess coverage; overrides may not support TypeScript.
	return nodeExecutable === process.execPath
		? {
				args,
				file: tscAfterSourcePath,
				options: { env, node: true, nodePath: nodeExecutable },
			}
		: {
				args: [tscAfterBundlePath, ...args],
				file: nodeExecutable,
				options: { env, node: false, nodePath: nodeExecutable },
			};
}

/** Strips color codes and the leading status timestamp, so assertions don't depend on the time. */
function normalizeLine(line: string): string {
	return stripVTControlCharacters(line).replace(STATUS_TIMESTAMP, "");
}
