import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "vitest";

import { CLEAN_MODES, listEmittedFiles, runTsc, runTscAfter } from "./cli.ts";
import {
	pathExists,
	readIfExists,
	readTree,
	toPlatformSep,
	writeJson,
} from "./fs.ts";
import { createProject, ISOLATED_COMPILER_OPTIONS } from "./project.ts";
import { EXTENDED_E2E_TIMEOUT_MS } from "./timeouts.ts";

describe("incremental builds", () => {
	it(
		"preserves the .tsbuildinfo file through cleanup so the next compile emits nothing",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, task }) => {
			const projectDir = await createProject(task);
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					incremental: true,
					outDir: "dist",
					rootDir: ".",
				},
				include: ["src"],
			});
			await runTsc([], { cwd: projectDir });

			const buildInfoFilePath = join(projectDir, "dist/tsconfig.tsbuildinfo");
			const staleOutput = join(projectDir, "dist/stale.js");
			await writeFile(staleOutput, "stale output");

			const cleanup = await runTscAfter(["--verbose"], {
				cwd: projectDir,
			});
			const emittedFiles = await listEmittedFiles(projectDir);

			const state = {
				buildInfoFileExists: await pathExists(buildInfoFilePath),
				cleanupExitCode: cleanup.exitCode,
				cleanupStdout: cleanup.stdout,
				emittedFiles,
				staleOutputExists: await pathExists(staleOutput),
			};

			expect(state.cleanupExitCode).toBe(0);
			expect(state.buildInfoFileExists).toBe(true);
			expect(state.staleOutputExists).toBe(false);
			expect(state.emittedFiles).toStrictEqual([]);
			expect(state.cleanupStdout).toContain(
				toPlatformSep(
					"Skipped (expected output file): dist/tsconfig.tsbuildinfo",
				),
			);
		},
	);

	it(
		"refreshes the .tsbuildinfo file after deleting a source before cleanup",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, task }) => {
			const projectDir = await createProject(task);
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					incremental: true,
					outDir: "dist",
					rootDir: ".",
				},
				include: ["src"],
			});

			const deletedSource = join(projectDir, "src/removed.ts");
			const buildInfoFilePath = join(projectDir, "dist/tsconfig.tsbuildinfo");
			const staleOutput = join(projectDir, "dist/src/removed.js");
			await writeFile(deletedSource, "export const removed = true;");
			await runTsc([], { cwd: projectDir });

			const buildInfoFileBeforeDeletion = await readIfExists(buildInfoFilePath);

			expect(buildInfoFileBeforeDeletion).toBeDefined();
			await expect(pathExists(staleOutput)).resolves.toBe(true);

			await unlink(deletedSource);
			await runTsc([], { cwd: projectDir });

			const buildInfoFileAfterRebuild = await readIfExists(buildInfoFilePath);

			await expect(pathExists(staleOutput)).resolves.toBe(true);

			const treeBeforeCleanup = await readTree(projectDir);
			const cleanup = await runTscAfter([], { cwd: projectDir });

			await expect(pathExists(staleOutput)).resolves.toBe(false);

			const treeAfterCleanup = await readTree(projectDir);
			const expectedTreeAfterCleanup = { ...treeBeforeCleanup };
			delete expectedTreeAfterCleanup["dist/src/removed.js"];

			const buildInfoFileAfterCleanup = await readIfExists(buildInfoFilePath);
			const emittedFiles = await listEmittedFiles(projectDir);

			expect(buildInfoFileAfterRebuild).not.toBe(buildInfoFileBeforeDeletion);
			expect(buildInfoFileAfterCleanup).toBe(buildInfoFileAfterRebuild);
			expect(cleanup.exitCode).toBe(0);
			expect(treeAfterCleanup).toStrictEqual(expectedTreeAfterCleanup);
			expect(emittedFiles).toStrictEqual([]);
		},
	);

	it.for(CLEAN_MODES)(
		"removes a stale default .tsbuildinfo file when incremental is off ($mode)",
		async ({ args, mode }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					outDir: "dist",
					rootDir: ".",
				},
				include: ["src"],
			});
			const staleBuildInfoFilePath = join(
				projectDir,
				"dist/tsconfig.tsbuildinfo",
			);
			await mkdir(join(projectDir, "dist"), { recursive: true });
			await writeFile(staleBuildInfoFilePath, "stale .tsbuildinfo file");

			const cleanup = await runTscAfter(args, { cwd: projectDir });

			const state = {
				cleanupStdout: cleanup.stdout,
				staleBuildInfoFileExists: await pathExists(staleBuildInfoFilePath),
			};

			expect(state.staleBuildInfoFileExists).toBe(mode === "dry");
			expect(
				state.cleanupStdout.includes(
					toPlatformSep("Would remove file: dist/tsconfig.tsbuildinfo"),
				),
			).toBe(mode === "dry");
		},
	);

	it.for(CLEAN_MODES)(
		"treats the configured .tsbuildinfo file as stale when incremental is off ($mode)",
		async ({ args, mode }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					outDir: "dist",
					rootDir: ".",
					tsBuildInfoFile: "dist/state/build.json",
				},
				include: ["src"],
			});
			const buildInfoFilePath = join(projectDir, "dist/state/build.json");
			await mkdir(join(projectDir, "dist/state"), { recursive: true });
			await writeFile(buildInfoFilePath, "ignored .tsbuildinfo file");

			const cleanup = await runTscAfter(args, { cwd: projectDir });

			const state = {
				buildInfoFileExists: await pathExists(buildInfoFilePath),
				cleanupStdout: cleanup.stdout,
			};

			expect(state.buildInfoFileExists).toBe(mode === "dry");
			expect(
				state.cleanupStdout.includes(
					toPlatformSep("Would remove file: dist/state/build.json"),
				),
			).toBe(mode === "dry");
		},
	);
});
