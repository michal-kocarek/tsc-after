import { mkdir, readdir, rm, unlink, writeFile } from "node:fs/promises";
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
