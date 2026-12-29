import {
	lstat,
	mkdir,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, it } from "vitest";

import { CLEAN_MODES, runTsc, runTscAfter, withCleanModes } from "./cli.ts";
import { pathExists, toPlatformSep, writeJson } from "./fs.ts";
import { createProject, ISOLATED_COMPILER_OPTIONS } from "./project.ts";

const WATCH_OPTIONS_CONFIG_LOCATIONS = [
	{ configLocation: "root" },
	{ configLocation: "inherited" },
] as const;

describe("stale outputs", { tags: ["extended"] }, () => {
	it("retains emitted JavaScript, declarations, and maps", async ({
		expect,
		task,
	}) => {
		const projectDir = await createProject(task);
		await writeJson(projectDir, "tsconfig.json", {
			compilerOptions: {
				...ISOLATED_COMPILER_OPTIONS,
				declaration: true,
				declarationMap: true,
				outDir: "dist",
				rootDir: "src",
				sourceMap: true,
			},
		});
		await runTsc([], { cwd: projectDir });
		const outputs = [
			"index.js",
			"index.js.map",
			"index.d.ts",
			"index.d.ts.map",
		];
		const contents: string[] = [];
		for (const file of outputs) {
			contents.push(await readFile(join(projectDir, "dist", file), "utf8"));
		}
		await writeFile(join(projectDir, "dist/stale.js"), "stale");

		const cleanup = await runTscAfter([], { cwd: projectDir });

		expect(cleanup.exitCode).toBe(0);

		const contentsAfterCleanup: string[] = [];
		for (const file of outputs) {
			contentsAfterCleanup.push(
				await readFile(join(projectDir, "dist", file), "utf8"),
			);
		}

		expect(contentsAfterCleanup).toStrictEqual(contents);
		await expect(pathExists(join(projectDir, "dist/stale.js"))).resolves.toBe(
			false,
		);
	});

	it("retains outputs when declarationDir is separate from outDir", async ({
		expect,
		task,
	}) => {
		const projectDir = await createProject(task);
		await writeJson(projectDir, "tsconfig.json", {
			compilerOptions: {
				...ISOLATED_COMPILER_OPTIONS,
				declaration: true,
				declarationDir: "types",
				outDir: "dist",
				rootDir: "src",
			},
		});
		await runTsc([], { cwd: projectDir });
		const outputs = [
			join(projectDir, "dist/index.js"),
			join(projectDir, "types/index.d.ts"),
		];
		const contents: string[] = [];
		for (const file of outputs) {
			contents.push(await readFile(file, "utf8"));
		}
		await writeFile(join(projectDir, "dist/stale.js"), "stale");
		await writeFile(join(projectDir, "types/stale.d.ts"), "stale");

		const cleanup = await runTscAfter([], { cwd: projectDir });

		expect(cleanup.exitCode).toBe(0);

		const contentsAfterCleanup: string[] = [];
		for (const file of outputs) {
			contentsAfterCleanup.push(await readFile(file, "utf8"));
		}

		expect(contentsAfterCleanup).toStrictEqual(contents);
		await expect(pathExists(join(projectDir, "dist/stale.js"))).resolves.toBe(
			false,
		);
		await expect(
			pathExists(join(projectDir, "types/stale.d.ts")),
		).resolves.toBe(false);
	});

	it.for(withCleanModes(WATCH_OPTIONS_CONFIG_LOCATIONS))(
		"cleans outputs when watchOptions are in the $configLocation config ($mode)",
		async ({ args, configLocation, mode }, { expect, task }) => {
			const projectDir = await createProject(task);
			const compilerOptions = {
				outDir: "dist",
				rootDir: "src",
				...ISOLATED_COMPILER_OPTIONS,
			};
			const configWithWatchOptions = {
				compilerOptions,
				watchOptions: { watchFile: "useFsEvents" },
			};
			await writeWatchOptionsConfig(
				projectDir,
				configLocation,
				configWithWatchOptions,
			);

			const compilation = await runTsc([], { cwd: projectDir });
			const emittedOutputPath = join(projectDir, "dist/index.js");
			const staleOutputPath = join(projectDir, "dist/stale.js");
			await writeFile(staleOutputPath, "stale output");
			const cleanup = await runTscAfter(args, {
				allowFailure: true,
				cwd: projectDir,
			});

			const cleanupState = {
				cleanupExitCode: cleanup.exitCode,
				compilationExitCode: compilation.exitCode,
				emittedOutputExists: await pathExists(emittedOutputPath),
				staleOutputExists: await pathExists(staleOutputPath),
				stderr: cleanup.stderr,
			};

			expect(cleanupState).toStrictEqual({
				cleanupExitCode: 0,
				compilationExitCode: 0,
				emittedOutputExists: true,
				staleOutputExists: mode === "dry",
				stderr: "",
			});
		},
	);

	it("removes stale outputs after tsc emits the project", async ({
		expect,
		task,
	}) => {
		const projectDir = await createProject(task);
		const staleSourceFile = join(projectDir, "src/lib.ts");
		const retainedSourceFile = join(projectDir, "src/index.ts");
		const staleOutput = join(projectDir, "dist/lib.js");
		const retainedOutput = join(projectDir, "dist/index.js");

		const compilation = await runTsc([], { cwd: projectDir });
		const outputsExistBeforeCleanup = [
			await pathExists(staleOutput),
			await pathExists(retainedOutput),
		];

		const retainedSourceContents = await readFile(retainedSourceFile, "utf8");
		const retainedOutputContents = await readFile(retainedOutput, "utf8");
		await rm(staleSourceFile);

		const cleanup = await runTscAfter([], { cwd: projectDir });

		const cleanupState = {
			cleanupExitCode: cleanup.exitCode,
			compilationExitCode: compilation.exitCode,
			outputsExistBeforeCleanup,
			retainedOutputUnchanged:
				(await readFile(retainedOutput, "utf8")) === retainedOutputContents,
			retainedSourceUnchanged:
				(await readFile(retainedSourceFile, "utf8")) === retainedSourceContents,
			staleOutputExistsAfterCleanup: await pathExists(staleOutput),
			staleSourceExistsAfterCleanup: await pathExists(staleSourceFile),
		};

		expect(cleanupState).toStrictEqual({
			cleanupExitCode: 0,
			compilationExitCode: 0,
			outputsExistBeforeCleanup: [true, true],
			retainedOutputUnchanged: true,
			retainedSourceUnchanged: true,
			staleOutputExistsAfterCleanup: false,
			staleSourceExistsAfterCleanup: false,
		});
	});

	it.for(CLEAN_MODES)(
		"cleans a nested outDir without removing source files ($mode)",
		async ({ args, mode }, { expect, task }) => {
			const projectDir = await createProject(task);
			const configPath = join(projectDir, "tsconfig.json");
			const sourcePath = join(projectDir, "src/index.ts");
			const staleOutputPath = join(projectDir, "src/out/stale.js");
			const configContents = JSON.stringify({
				compilerOptions: { outDir: "src/out", rootDir: "src" },
			});
			const sourceContents = await readFile(sourcePath, "utf8");
			await writeFile(configPath, configContents);
			await mkdir(dirname(staleOutputPath), { recursive: true });
			await writeFile(staleOutputPath, "stale output");

			const cleanup = await runTscAfter(args, {
				allowFailure: true,
				cwd: projectDir,
			});

			const cleanupState = {
				cleanup,
				configContentsAfter: await readFile(configPath, "utf8"),
				sourceContents,
				sourceContentsAfter: await readFile(sourcePath, "utf8"),
				staleOutputExists: await pathExists(staleOutputPath),
			};

			expect({
				configContentsAfter: cleanupState.configContentsAfter,
				exitCode: cleanupState.cleanup.exitCode,
				sourceContents: cleanupState.sourceContents,
				sourceContentsAfter: cleanupState.sourceContentsAfter,
				staleOutputExists: cleanupState.staleOutputExists,
				stderr: cleanupState.cleanup.stderr,
			}).toStrictEqual({
				configContentsAfter: JSON.stringify({
					compilerOptions: { outDir: "src/out", rootDir: "src" },
				}),
				exitCode: 0,
				sourceContents: cleanupState.sourceContents,
				sourceContentsAfter: cleanupState.sourceContents,
				staleOutputExists: mode === "dry",
				stderr: "",
			});
		},
	);

	it("skips symbolic links inside outDir without following them", async ({
		expect,
		task,
	}) => {
		const projectDir = await createProject(task);
		const linkTarget = join(projectDir, "link-target");
		const linkTargetFile = join(linkTarget, "stale.js");
		const staleOutput = join(projectDir, "dist/stale.js");
		const links = ["dist/dir-link", "dist/file-link.js", "dist/dangling.js"];
		await mkdir(linkTarget);
		await mkdir(dirname(staleOutput));
		await writeFile(linkTargetFile, "stale-looking file behind a link");
		await writeFile(staleOutput, "stale output");
		await symlink(linkTarget, join(projectDir, "dist/dir-link"), "dir");
		await symlink(linkTargetFile, join(projectDir, "dist/file-link.js"));
		await symlink(
			join(linkTarget, "missing.js"),
			join(projectDir, "dist/dangling.js"),
		);

		const cleanup = await runTscAfter([], {
			allowFailure: true,
			cwd: projectDir,
		});

		const linksAreKept: boolean[] = [];
		for (const link of links) {
			linksAreKept.push((await lstat(join(projectDir, link))).isSymbolicLink());
		}
		const cleanupState = {
			exitCode: cleanup.exitCode,
			linksAreKept,
			linkTargetFileExists: await pathExists(linkTargetFile),
			staleOutputExists: await pathExists(staleOutput),
			stderr: cleanup.stderr,
		};

		expect(cleanupState).toStrictEqual({
			exitCode: 0,
			linksAreKept: [true, true, true],
			linkTargetFileExists: true,
			staleOutputExists: false,
			stderr: "",
		});
	});

	it.for(
		withCleanModes([{ outDir: "dist" }, { outDir: "missing-parent/dist" }]),
	)(
		"treats missing output directory $outDir as a no-op ($mode)",
		async ({ args, mode, outDir }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeFile(
				join(projectDir, "tsconfig.json"),
				JSON.stringify({
					compilerOptions: { outDir, rootDir: "src" },
				}),
			);

			const sourceContents = await readFile(
				join(projectDir, "src/lib.ts"),
				"utf8",
			);
			const cleanup = await runTscAfter(args, {
				allowFailure: true,
				cwd: projectDir,
			});

			const cleanupState = {
				cleanup,
				outDirExists: await pathExists(join(projectDir, outDir)),
				sourceUnchanged:
					(await readFile(join(projectDir, "src/lib.ts"), "utf8")) ===
					sourceContents,
			};

			expect({
				exitCode: cleanupState.cleanup.exitCode,
				expectedOutput:
					cleanupState.cleanup.stdout.includes(
						"Using tsconfig: tsconfig.json",
					) &&
					(mode !== "dry" ||
						cleanupState.cleanup.stdout.includes(
							toPlatformSep(`tsc-after: Nothing to remove from ${outDir}`),
						)),
				outDirExists: cleanupState.outDirExists,
				sourceUnchanged: cleanupState.sourceUnchanged,
				stderr: cleanupState.cleanup.stderr,
			}).toStrictEqual({
				exitCode: 0,
				expectedOutput: true,
				outDirExists: false,
				sourceUnchanged: true,
				stderr: "",
			});
		},
	);
});

async function writeWatchOptionsConfig(
	projectDir: string,
	configLocation: (typeof WATCH_OPTIONS_CONFIG_LOCATIONS)[number]["configLocation"],
	config: unknown,
): Promise<void> {
	if (configLocation === "root") {
		await writeJson(projectDir, "tsconfig.json", config);
	} else {
		await writeJson(projectDir, "base.json", config);
		await writeJson(projectDir, "tsconfig.json", { extends: "./base.json" });
	}
}
