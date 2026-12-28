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
const tscAfterSourcePath = resolve(repositoryRoot, "src/cli.ts");
const tscAfterPath = resolve(repositoryRoot, "bin/tsc-after.js");
const TS_EMITTED_FILE_PREFIX = "TSFILE:";

interface ProjectOptions {
	fixtureDir?: string;
	prefix?: string;
}

interface RunOptions {
	allowFailure?: boolean;
	cwd?: string;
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
	const nodeExecutable = getNodeExecutable();
	const runOptions = {
		...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
		env: {
			FORCE_COLOR: undefined,
			NO_COLOR: "1",
		},
		reject: !(opts.allowFailure ?? false),
	};

	// Run source under Vitest's Node for subprocess coverage; overrides may not support TypeScript.
	// Note: supported Node 16 and 18 cannot execute TypeScript source directly
	const result =
		nodeExecutable === process.execPath
			? await execa(tscAfterSourcePath, args, {
					...runOptions,
					node: true,
					nodePath: nodeExecutable,
				})
			: await execa(nodeExecutable, [tscAfterPath, ...args], runOptions);

	result.stdout = stripVTControlCharacters(result.stdout);
	result.stderr = stripVTControlCharacters(result.stderr);

	return result;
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
