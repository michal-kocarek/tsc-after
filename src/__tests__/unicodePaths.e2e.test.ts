import { link, mkdir, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "vitest";

import { CLEAN_MODES, runTsc, runTscAfter } from "./cli.ts";
import { pathExists, readIfExists, readTree, writeJson } from "./fs.ts";
import { createProject, ISOLATED_COMPILER_OPTIONS } from "./project.ts";
import { EXTENDED_E2E_TIMEOUT_MS } from "./timeouts.ts";

const NFC_FILE_STEM = "caf\u00e9";
const NFD_FILE_STEM = "cafe\u0301";

describe("unicode path normalization", () => {
	it.for(CLEAN_MODES)(
		"refuses copy destinations that are distinct hard links to the same file ($mode)",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ args }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeOutputConfig(projectDir);
			await mkdir(join(projectDir, "copy"));
			await mkdir(join(projectDir, "dist"));
			await writeFile(join(projectDir, "copy/one.txt"), "one\n");
			await writeFile(join(projectDir, "copy/two.txt"), "two\n");
			const first = join(projectDir, "dist", `${NFC_FILE_STEM}.txt`);
			const second = join(projectDir, "dist", `${NFD_FILE_STEM}.txt`);
			await writeFile(first, "original\n");
			await createIfDistinct(second, () => link(first, second));
			const before = await readTree(projectDir);

			const result = await runTscAfter(
				[
					...args,
					"--copy",
					`copy/one.txt:${NFC_FILE_STEM}.txt`,
					"--copy",
					`copy/two.txt:${NFD_FILE_STEM}.txt`,
				],
				{ allowFailure: true, cwd: projectDir },
			);

			expect(result.exitCode).not.toBe(0);
			expect(result.stderr).toContain("another copy destination");
			expect(await readTree(projectDir)).toStrictEqual(before);
		},
	);

	it.for(CLEAN_MODES)(
		"refuses a copy source inside a Unicode-aliased cleanup root ($mode)",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ args }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					outDir: NFC_FILE_STEM,
					rootDir: "src",
				},
				include: ["src"],
			});
			await mkdir(join(projectDir, NFC_FILE_STEM));
			const sameFilesystemName = await pathExists(
				join(projectDir, NFD_FILE_STEM),
			);
			await mkdir(join(projectDir, NFD_FILE_STEM), { recursive: true });
			await writeFile(
				join(projectDir, NFD_FILE_STEM, "source.txt"),
				"source\n",
			);
			const before = await readTree(projectDir);

			const result = await runTscAfter(
				[...args, "--copy", `${NFD_FILE_STEM}/source.txt:copied.txt`],
				{ allowFailure: true, cwd: projectDir },
			);

			expect(result.exitCode === 0).toBe(!sameFilesystemName);
			expect(sameFilesystemName ? result.stderr : "inside outDir").toContain(
				"inside outDir",
			);
			expect(
				sameFilesystemName ? await readTree(projectDir) : before,
			).toStrictEqual(before);
			expect(
				await readIfExists(join(projectDir, NFD_FILE_STEM, "source.txt")),
			).toBe("source\n");
		},
	);

	it.for(CLEAN_MODES)(
		"distinguishes existing copy destinations when the filesystem does ($mode)",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ args, mode }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeOutputConfig(projectDir);
			await mkdir(join(projectDir, "copy"));
			await mkdir(join(projectDir, "dist"));
			await writeFile(join(projectDir, "copy/one.txt"), "one\n");
			await writeFile(join(projectDir, "copy/two.txt"), "two\n");
			const first = join(projectDir, "dist", `${NFC_FILE_STEM}.txt`);
			const second = join(projectDir, "dist", `${NFD_FILE_STEM}.txt`);
			await writeFile(first, "first old\n");
			const sameFilesystemName = await createIfDistinct(second, () =>
				writeFile(second, "second old\n"),
			);
			const before = await readTree(projectDir);

			const result = await runTscAfter(
				[
					...args,
					"--copy",
					`copy/one.txt:${NFC_FILE_STEM}.txt`,
					"--copy",
					`copy/two.txt:${NFD_FILE_STEM}.txt`,
				],
				{ allowFailure: true, cwd: projectDir },
			);

			expect(result.exitCode === 0).toBe(!sameFilesystemName);
			expect(
				sameFilesystemName ? await readTree(projectDir) : before,
			).toStrictEqual(before);
			expect(await readIfExists(first)).toBe(
				sameFilesystemName || mode === "dry" ? "first old\n" : "one\n",
			);
			expect(await readIfExists(second)).toBe(
				sameFilesystemName
					? "first old\n"
					: mode === "dry"
						? "second old\n"
						: "two\n",
			);
		},
	);

	it.for(CLEAN_MODES)(
		"refuses ambiguous Unicode copy destinations before changing files ($mode)",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ args }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeOutputConfig(projectDir);
			await mkdir(join(projectDir, "copy"));
			await writeFile(join(projectDir, "copy/one.txt"), "one\n");
			await writeFile(join(projectDir, "copy/two.txt"), "two\n");
			const before = await readTree(projectDir);

			const result = await runTscAfter(
				[
					...args,
					"--copy",
					`copy/one.txt:${NFC_FILE_STEM}.txt`,
					"--copy",
					`copy/two.txt:${NFD_FILE_STEM}.txt`,
				],
				{ allowFailure: true, cwd: projectDir },
			);

			expect(result.exitCode).not.toBe(0);
			expect(result.stderr).toContain("another copy destination");
			expect(await readTree(projectDir)).toStrictEqual(before);
		},
	);

	it.for(CLEAN_MODES)(
		"removes a distinct stale hard link without removing the current output ($mode)",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ args, mode }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeOutputConfig(projectDir);
			await writeFile(
				join(projectDir, "src", `${NFD_FILE_STEM}.ts`),
				"export const value = 2;\n",
			);
			await runTsc([], { cwd: projectDir });
			const currentPath = join(projectDir, "dist", `${NFD_FILE_STEM}.js`);
			const stalePath = join(projectDir, "dist", `${NFC_FILE_STEM}.js`);
			const sameFilesystemName = await createIfDistinct(stalePath, () =>
				link(currentPath, stalePath),
			);

			await runTscAfter(args, { cwd: projectDir });

			expect(await pathExists(currentPath)).toBe(true);
			expect(await pathExists(stalePath)).toBe(
				sameFilesystemName || mode === "dry",
			);
		},
	);

	it.for(CLEAN_MODES)(
		"preserves current output when a filename changes from NFC to NFD ($mode)",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ args, mode }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeOutputConfig(projectDir);
			const srcDir = join(projectDir, "src");
			const outDir = join(projectDir, "dist");
			await writeFile(
				join(srcDir, `${NFC_FILE_STEM}.ts`),
				"export const value = 1;\n",
			);
			await runTsc([], { cwd: projectDir });
			const sourceNamesBefore = await readdir(srcDir);
			const outputNamesBefore = await readdir(outDir);
			const sameFilesystemName = await pathExists(
				join(srcDir, `${NFD_FILE_STEM}.ts`),
			);

			await unlink(join(srcDir, `${NFC_FILE_STEM}.ts`));
			await writeFile(
				join(srcDir, `${NFD_FILE_STEM}.ts`),
				"export const value = 2;\n",
			);
			await runTsc([], { cwd: projectDir });
			const sourceNamesAfterCompile = await readdir(srcDir);
			const outputNamesAfterCompile = await readdir(outDir);
			const projectTreeBeforeCleanup = await readTree(projectDir);
			const cleanup = await runTscAfter([...args, "--verbose"], {
				cwd: projectDir,
			});
			const outputNamesAfterCleanup = await readdir(outDir);
			const projectTreeAfterCleanup = await readTree(projectDir);
			const outputContents = await readIfExists(
				join(outDir, `${NFD_FILE_STEM}.js`),
			);

			await recordProbe(`unicode-filename-nfc-to-nfd-${mode}.json`, {
				cleanup: cleanup.stdout,
				mode,
				outputContents,
				outputNamesAfterCleanup: exactNames(outputNamesAfterCleanup),
				outputNamesAfterCompile: exactNames(outputNamesAfterCompile),
				outputNamesBefore: exactNames(outputNamesBefore),
				projectTreeAfterCleanup,
				projectTreeBeforeCleanup,
				sameFilesystemName,
				sourceNamesAfterCompile: exactNames(sourceNamesAfterCompile),
				sourceNamesBefore: exactNames(sourceNamesBefore),
			});

			expect(cleanup.exitCode).toBe(0);

			expect(cleanup.stdout.includes("Would remove file:")).toBe(
				!sameFilesystemName && mode === "dry",
			);
			expect(cleanup.stdout.includes("Removed file:")).toBe(
				!sameFilesystemName && mode === "normal",
			);
			expect(await pathExists(join(outDir, `${NFC_FILE_STEM}.js`))).toBe(
				sameFilesystemName || mode === "dry",
			);

			expect(nonOutputTree(projectTreeAfterCleanup)).toStrictEqual(
				nonOutputTree(projectTreeBeforeCleanup),
			);
			expect(outputContents).toContain("value = 2");
		},
	);

	it.for(CLEAN_MODES)(
		"preserves current output when a filename changes from NFD to NFC ($mode)",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ args, mode }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeOutputConfig(projectDir);
			const srcDir = join(projectDir, "src");
			const outDir = join(projectDir, "dist");
			await writeFile(
				join(srcDir, `${NFD_FILE_STEM}.ts`),
				"export const value = 1;\n",
			);
			await runTsc([], { cwd: projectDir });
			const sourceNamesBefore = await readdir(srcDir);
			const outputNamesBefore = await readdir(outDir);
			const sameFilesystemName = await pathExists(
				join(srcDir, `${NFC_FILE_STEM}.ts`),
			);

			await unlink(join(srcDir, `${NFD_FILE_STEM}.ts`));
			await writeFile(
				join(srcDir, `${NFC_FILE_STEM}.ts`),
				"export const value = 2;\n",
			);
			await runTsc([], { cwd: projectDir });
			const sourceNamesAfterCompile = await readdir(srcDir);
			const outputNamesAfterCompile = await readdir(outDir);
			const projectTreeBeforeCleanup = await readTree(projectDir);
			const cleanup = await runTscAfter([...args, "--verbose"], {
				cwd: projectDir,
			});
			const outputNamesAfterCleanup = await readdir(outDir);
			const projectTreeAfterCleanup = await readTree(projectDir);
			const outputContents = await readIfExists(
				join(outDir, `${NFC_FILE_STEM}.js`),
			);

			await recordProbe(`unicode-filename-nfd-to-nfc-${mode}.json`, {
				cleanup: cleanup.stdout,
				mode,
				outputContents,
				outputNamesAfterCleanup: exactNames(outputNamesAfterCleanup),
				outputNamesAfterCompile: exactNames(outputNamesAfterCompile),
				outputNamesBefore: exactNames(outputNamesBefore),
				projectTreeAfterCleanup,
				projectTreeBeforeCleanup,
				sameFilesystemName,
				sourceNamesAfterCompile: exactNames(sourceNamesAfterCompile),
				sourceNamesBefore: exactNames(sourceNamesBefore),
			});

			expect(cleanup.exitCode).toBe(0);

			expect(cleanup.stdout.includes("Would remove file:")).toBe(
				!sameFilesystemName && mode === "dry",
			);
			expect(cleanup.stdout.includes("Removed file:")).toBe(
				!sameFilesystemName && mode === "normal",
			);
			expect(await pathExists(join(outDir, `${NFD_FILE_STEM}.js`))).toBe(
				sameFilesystemName || mode === "dry",
			);

			expect(nonOutputTree(projectTreeAfterCleanup)).toStrictEqual(
				nonOutputTree(projectTreeBeforeCleanup),
			);
			expect(outputContents).toContain("value = 2");
		},
	);

	it.for(CLEAN_MODES)(
		"preserves current output when an accented directory changes spelling ($mode)",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ args, mode }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeOutputConfig(projectDir);
			const srcDir = join(projectDir, "src");
			const outDir = join(projectDir, "dist");
			const initialDir = join(srcDir, NFC_FILE_STEM);
			const currentDir = join(srcDir, NFD_FILE_STEM);
			await mkdir(initialDir);
			await writeFile(
				join(initialDir, "index.ts"),
				"export const value = 1;\n",
			);
			await runTsc([], { cwd: projectDir });
			const sourceNamesBefore = await readdir(srcDir);
			const outputNamesBefore = await readdir(outDir);
			const sameFilesystemName = await pathExists(currentDir);

			await rm(initialDir, { recursive: true });
			await mkdir(currentDir);
			await writeFile(
				join(currentDir, "index.ts"),
				"export const value = 2;\n",
			);
			await runTsc([], { cwd: projectDir });
			const sourceNamesAfterCompile = await readdir(srcDir);
			const outputNamesAfterCompile = await readdir(outDir);
			const projectTreeBeforeCleanup = await readTree(projectDir);
			const cleanup = await runTscAfter([...args, "--verbose"], {
				cwd: projectDir,
			});
			const outputNamesAfterCleanup = await readdir(outDir);
			const projectTreeAfterCleanup = await readTree(projectDir);
			const outputContents = await readIfExists(
				join(outDir, NFD_FILE_STEM, "index.js"),
			);

			await recordProbe(`unicode-directory-nfc-to-nfd-${mode}.json`, {
				cleanup: cleanup.stdout,
				mode,
				outputContents,
				outputNamesAfterCleanup: exactNames(outputNamesAfterCleanup),
				outputNamesAfterCompile: exactNames(outputNamesAfterCompile),
				outputNamesBefore: exactNames(outputNamesBefore),
				projectTreeAfterCleanup,
				projectTreeBeforeCleanup,
				sameFilesystemName,
				sourceNamesAfterCompile: exactNames(sourceNamesAfterCompile),
				sourceNamesBefore: exactNames(sourceNamesBefore),
			});

			expect(cleanup.exitCode).toBe(0);

			expect(cleanup.stdout.includes("Would remove file:")).toBe(
				!sameFilesystemName && mode === "dry",
			);
			expect(cleanup.stdout.includes("Removed file:")).toBe(
				!sameFilesystemName && mode === "normal",
			);
			expect(await pathExists(join(outDir, NFC_FILE_STEM, "index.js"))).toBe(
				sameFilesystemName || mode === "dry",
			);

			expect(nonOutputTree(projectTreeAfterCleanup)).toStrictEqual(
				nonOutputTree(projectTreeBeforeCleanup),
			);
			expect(outputContents).toContain("value = 2");
		},
	);

	it.for(CLEAN_MODES)(
		"preserves a copy destination when its spelling changes ($mode)",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ args, mode }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeOutputConfig(projectDir);
			const outDir = join(projectDir, "dist");
			const sourceDir = join(projectDir, "copy");
			await mkdir(sourceDir);
			await writeFile(join(sourceDir, "source.txt"), "copied content\n");
			await runTscAfter(["--copy", `copy/source.txt:${NFC_FILE_STEM}.txt`], {
				cwd: projectDir,
			});
			const outputNamesBefore = await readdir(outDir);
			const sameFilesystemName = await pathExists(
				join(outDir, `${NFD_FILE_STEM}.txt`),
			);
			const projectTreeBeforeCleanup = await readTree(projectDir);
			const cleanup = await runTscAfter(
				[
					...args,
					"--verbose",
					"--copy",
					`copy/source.txt:${NFD_FILE_STEM}.txt`,
				],
				{ cwd: projectDir },
			);
			const outputNamesAfterCleanup = await readdir(outDir);
			const projectTreeAfterCleanup = await readTree(projectDir);
			const outputContents = await readIfExists(
				join(outDir, `${NFD_FILE_STEM}.txt`),
			);

			await recordProbe(`unicode-copy-destination-${mode}.json`, {
				cleanup: cleanup.stdout,
				mode,
				outputContents,
				outputNamesAfterCleanup: exactNames(outputNamesAfterCleanup),
				outputNamesBefore: exactNames(outputNamesBefore),
				projectTreeAfterCleanup,
				projectTreeBeforeCleanup,
				sameFilesystemName,
			});

			expect(cleanup.exitCode).toBe(0);

			expect(cleanup.stdout.includes("Would remove file:")).toBe(
				!sameFilesystemName && mode === "dry",
			);
			expect(cleanup.stdout.includes("Removed file:")).toBe(
				!sameFilesystemName && mode === "normal",
			);
			expect(await pathExists(join(outDir, `${NFC_FILE_STEM}.txt`))).toBe(
				sameFilesystemName || mode === "dry",
			);

			expect(nonOutputTree(projectTreeAfterCleanup)).toStrictEqual(
				nonOutputTree(projectTreeBeforeCleanup),
			);
			expect(outputContents).toBe(
				mode === "dry" && !sameFilesystemName ? undefined : "copied content\n",
			);
		},
	);
});

async function createIfDistinct(
	filePath: string,
	create: () => Promise<void>,
): Promise<boolean> {
	const sameFilesystemName = await pathExists(filePath);
	if (!sameFilesystemName) {
		await create();
	}
	return sameFilesystemName;
}

function exactNames(names: string[]): { codePoints: string[]; name: string }[] {
	return names.map((name) => ({
		codePoints: Array.from(
			name,
			(character) =>
				`U+${character.codePointAt(0)?.toString(16).toUpperCase() ?? "?"}`,
		),
		name,
	}));
}

function nonOutputTree(tree: Record<string, string>): Record<string, string> {
	return Object.fromEntries(
		Object.entries(tree).filter(([filePath]) => !filePath.startsWith("dist/")),
	);
}

async function recordProbe(fileName: string, value: unknown): Promise<void> {
	// CI uploads this directory so the exact filesystem spellings remain available after the run.
	// eslint-disable-next-line n/no-process-env -- CI captures the macOS filesystem probe with its test artifacts.
	const testResultsDir = process.env["TEST_RESULTS_DIR"];
	if (testResultsDir === undefined) {
		return;
	}

	await mkdir(testResultsDir, { recursive: true });
	await writeFile(
		join(testResultsDir, fileName),
		`${JSON.stringify(value, undefined, "\t")}\n`,
	);
}

async function writeOutputConfig(projectDir: string): Promise<void> {
	await writeJson(projectDir, "tsconfig.json", {
		compilerOptions: {
			...ISOLATED_COMPILER_OPTIONS,
			module: "commonjs",
			outDir: "dist",
			rootDir: "src",
		},
		include: ["src"],
	});
}
