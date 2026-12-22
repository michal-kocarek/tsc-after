import {
	mkdir,
	readFile,
	stat,
	symlink,
	unlink,
	utimes,
	writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, it } from "vitest";

import {
	cliOutcome,
	ISOLATED_COMPILER_OPTIONS,
	listEmittedFiles,
	pathExists,
	readTree,
	runTsc,
	runTscAfter,
	toPlatformSep,
	withCleanModes,
	withProject,
	writeJson,
} from "./project.ts";
import { EXTENDED_E2E_TIMEOUT_MS } from "./timeouts.ts";

describe("copy", () => {
	it.for(withCleanModes([{ name: "copy with cleanup" }]))(
		"copies a file while cleaning stale outputs ($mode)",
		async ({ args, mode }, { expect, task }) => {
			await withProject(task, async (projectDir) => {
				await runTsc([], { cwd: projectDir });
				await writeJson(projectDir, "src/schema.json", { version: 1 });
				await writeFile(join(projectDir, "dist/stale.js"), "stale");

				const cleanup = await runTscAfter(
					[...args, "--copy", "src/schema.json:assets/schema.json"],
					{ cwd: projectDir },
				);

				expect(cleanup.exitCode).toBe(0);
				expect(cleanup.stdout.split("\n")).toStrictEqual(
					(mode === "dry"
						? [
								"Using tsconfig: tsconfig.json",
								"Would remove file: dist/stale.js",
								"Would copy file: src/schema.json -> dist/assets/schema.json",
								"tsc-after: Would copy 1 file and remove 1 file from dist",
							]
						: [
								"Using tsconfig: tsconfig.json",
								"tsc-after: Copied 1 file and removed 1 file from dist",
							]
					).map(toPlatformSep),
				);

				if (mode === "dry") {
					await expect(
						readFile(join(projectDir, "dist/stale.js"), "utf8"),
					).resolves.toBe("stale");
					await expect(
						pathExists(join(projectDir, "dist/assets/schema.json")),
					).resolves.toBe(false);
				} else {
					await expect(
						pathExists(join(projectDir, "dist/stale.js")),
					).resolves.toBe(false);
					await expect(
						readFile(join(projectDir, "dist/assets/schema.json"), "utf8"),
					).resolves.toBe('{"version":1}');
				}
			});
		},
	);

	it.for(withCleanModes([{ name: "directory copy with cleanup" }]))(
		"copies directory files and cleans stale outputs ($mode)",
		async ({ args, mode }, { expect, task }) => {
			await withProject(task, async (projectDir) => {
				await runTsc([], { cwd: projectDir });
				await mkdir(join(projectDir, "public/icons"), { recursive: true });
				await writeFile(join(projectDir, "public/icons/logo.svg"), "logo");
				await writeFile(join(projectDir, "public/readme.txt"), "readme");
				await writeFile(join(projectDir, "dist/stale.js"), "stale");

				const cleanup = await runTscAfter(
					[...args, "--copy", "public:static"],
					{ cwd: projectDir },
				);

				expect(cleanup.exitCode).toBe(0);
				expect(cleanup.stdout).toContain(
					toPlatformSep(
						mode === "dry"
							? "Would copy file: public/icons/logo.svg -> dist/static/icons/logo.svg"
							: "tsc-after: Copied 2 files and removed 1 file from dist",
					),
				);

				if (mode === "dry") {
					await expect(
						pathExists(join(projectDir, "dist/static/icons/logo.svg")),
					).resolves.toBe(false);
					await expect(
						pathExists(join(projectDir, "dist/stale.js")),
					).resolves.toBe(true);
				} else {
					await expect(
						readFile(join(projectDir, "dist/static/icons/logo.svg"), "utf8"),
					).resolves.toBe("logo");
					await expect(
						pathExists(join(projectDir, "dist/stale.js")),
					).resolves.toBe(false);
				}
			});
		},
	);

	it(
		"copies directory files directly into outDir and shares it with compiler outputs",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, task }) => {
			await withProject(task, async (projectDir) => {
				await runTsc([], { cwd: projectDir });
				await mkdir(join(projectDir, "public"));
				await writeFile(join(projectDir, "public/asset.txt"), "asset");

				const result = await runTscAfter(["--copy", "public:."], {
					cwd: projectDir,
				});

				expect(result.exitCode).toBe(0);
				await expect(
					readFile(join(projectDir, "dist/asset.txt"), "utf8"),
				).resolves.toBe("asset");
				await expect(
					pathExists(join(projectDir, "dist/index.js")),
				).resolves.toBe(true);
			});
		},
	);

	it(
		"removes stale files from a directory copy",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, task }) => {
			await withProject(task, async (projectDir) => {
				await runTsc([], { cwd: projectDir });
				await mkdir(join(projectDir, "public"));
				await writeFile(join(projectDir, "public/keep.json"), "keep");
				await writeFile(join(projectDir, "public/stale.json"), "stale");
				await runTscAfter(["--copy", "public:assets"], { cwd: projectDir });
				await unlink(join(projectDir, "public/stale.json"));

				const result = await runTscAfter(["--copy", "public:assets"], {
					cwd: projectDir,
				});

				expect(result.stdout).toContain("tsc-after: Removed 1 file from dist");
				await expect(
					pathExists(join(projectDir, "dist/assets/stale.json")),
				).resolves.toBe(false);
				await expect(
					readFile(join(projectDir, "dist/assets/keep.json"), "utf8"),
				).resolves.toBe("keep");
			});
		},
	);

	it(
		"keeps stale files from a directory copy with --noClean",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, task }) => {
			await withProject(task, async (projectDir) => {
				await runTsc([], { cwd: projectDir });
				await mkdir(join(projectDir, "public"));
				await writeFile(join(projectDir, "public/keep.json"), "keep");
				await writeFile(join(projectDir, "public/stale.json"), "stale");
				await runTscAfter(["--copy", "public:assets"], { cwd: projectDir });
				await unlink(join(projectDir, "public/stale.json"));

				await runTscAfter(["--noClean", "--copy", "public:assets"], {
					cwd: projectDir,
				});

				await expect(
					readFile(join(projectDir, "dist/assets/stale.json"), "utf8"),
				).resolves.toBe("stale");
			});
		},
	);

	it(
		"skips every unchanged file in a directory copy on the second run",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, task }) => {
			await withProject(task, async (projectDir) => {
				await runTsc([], { cwd: projectDir });
				await mkdir(join(projectDir, "public"));
				await writeFile(join(projectDir, "public/one.json"), "one");
				await writeFile(join(projectDir, "public/two.json"), "two");
				await runTscAfter(["--copy", "public:assets"], { cwd: projectDir });

				const secondRun = await runTscAfter(
					["--verbose", "--copy", "public:assets"],
					{ cwd: projectDir },
				);

				expect(secondRun.stdout).toContain(
					toPlatformSep(
						"Skipped (up to date): public/one.json -> dist/assets/one.json",
					),
				);
				expect(secondRun.stdout).toContain(
					toPlatformSep(
						"Skipped (up to date): public/two.json -> dist/assets/two.json",
					),
				);
				expect(secondRun.stdout).not.toContain("Copied file:");
			});
		},
	);

	it("reports an empty directory source without creating its destination", async ({
		expect,
		task,
	}) => {
		await withProject(task, async (projectDir) => {
			await runTsc([], { cwd: projectDir });
			await mkdir(join(projectDir, "public/empty"), { recursive: true });

			const result = await runTscAfter(["--dry", "--copy", "public:static"], {
				cwd: projectDir,
			});

			expect(result.stdout).toContain(
				"tsc-after: Nothing to copy or remove from dist",
			);
			await expect(pathExists(join(projectDir, "dist/static"))).resolves.toBe(
				false,
			);
		});
	});

	it(
		"skips an up-to-date copy without changing its modification time",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, task }) => {
			await withProject(task, async (projectDir) => {
				await runTsc([], { cwd: projectDir });
				await writeJson(projectDir, "src/schema.json", { version: 1 });
				await runTscAfter(["--copy", "src/schema.json:schema.json"], {
					cwd: projectDir,
				});

				const destinationPath = join(projectDir, "dist/schema.json");
				const before = await stat(destinationPath);
				const secondRun = await runTscAfter(
					["--verbose", "--copy", "src/schema.json:schema.json"],
					{ cwd: projectDir },
				);
				const after = await stat(destinationPath);

				expect(secondRun.stdout).toContain(
					toPlatformSep(
						"Skipped (up to date): src/schema.json -> dist/schema.json",
					),
				);
				expect(after.mtimeMs).toBe(before.mtimeMs);
			});
		},
	);

	it(
		"recopies a destination with an older modification time",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, task }) => {
			await withProject(task, async (projectDir) => {
				await runTsc([], { cwd: projectDir });
				await writeJson(projectDir, "src/schema.json", { version: 1 });
				await runTscAfter(["--copy", "src/schema.json:schema.json"], {
					cwd: projectDir,
				});

				const sourcePath = join(projectDir, "src/schema.json");
				const destinationPath = join(projectDir, "dist/schema.json");
				const oldTime = new Date("2000-01-01T00:00:00.000Z");
				await utimes(destinationPath, oldTime, oldTime);
				const sourceStat = await stat(sourcePath);
				const secondRun = await runTscAfter(
					["--verbose", "--copy", "src/schema.json:schema.json"],
					{ cwd: projectDir },
				);
				const destinationStat = await stat(destinationPath);

				expect(secondRun.stdout).toContain(
					toPlatformSep("Copied file: src/schema.json -> dist/schema.json"),
				);
				expect(
					Math.abs(destinationStat.mtimeMs - sourceStat.mtimeMs),
				).toBeLessThan(1);
			});
		},
	);

	it(
		"removes a previous destination after its copy entry is dropped",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, task }) => {
			await withProject(task, async (projectDir) => {
				await runTsc([], { cwd: projectDir });
				await writeJson(projectDir, "src/schema.json", { version: 1 });
				await runTscAfter(["--copy", "src/schema.json:schema.json"], {
					cwd: projectDir,
				});

				const cleanup = await runTscAfter([], { cwd: projectDir });

				expect(cleanup.stdout).toContain("tsc-after: Removed 1 file from dist");
				await expect(
					pathExists(join(projectDir, "dist/schema.json")),
				).resolves.toBe(false);
			});
		},
	);

	it(
		"keeps a dropped destination when cleaning is disabled",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, task }) => {
			await withProject(task, async (projectDir) => {
				await runTsc([], { cwd: projectDir });
				await writeJson(projectDir, "src/schema.json", { version: 1 });
				await writeJson(projectDir, "src/other.json", { version: 2 });
				await runTscAfter(["--copy", "src/schema.json:schema.json"], {
					cwd: projectDir,
				});

				await runTscAfter(
					["--noClean", "--copy", "src/other.json:other.json"],
					{
						cwd: projectDir,
					},
				);

				await expect(
					readFile(join(projectDir, "dist/schema.json"), "utf8"),
				).resolves.toBe('{"version":1}');
				await expect(
					readFile(join(projectDir, "dist/other.json"), "utf8"),
				).resolves.toBe('{"version":2}');
			});
		},
	);

	it("copies without removing stale outputs with --noClean", async ({
		expect,
		task,
	}) => {
		await withProject(task, async (projectDir) => {
			await runTsc([], { cwd: projectDir });
			await writeJson(projectDir, "src/schema.json", { version: 1 });
			await writeFile(join(projectDir, "dist/stale.js"), "stale");

			const cleanup = await runTscAfter(
				["--noClean", "--copy", "src/schema.json:schema.json"],
				{ cwd: projectDir },
			);

			expect(cleanup.stdout.split("\n")).toStrictEqual([
				"Using tsconfig: tsconfig.json",
				"tsc-after: Copied 1 file to dist",
			]);
			await expect(
				readFile(join(projectDir, "dist/stale.js"), "utf8"),
			).resolves.toBe("stale");
			await expect(
				readFile(join(projectDir, "dist/schema.json"), "utf8"),
			).resolves.toBe('{"version":1}');
		});
	});

	it("lists copied and up-to-date files in verbose output", async ({
		expect,
		task,
	}) => {
		await withProject(task, async (projectDir) => {
			await runTsc([], { cwd: projectDir });
			await writeJson(projectDir, "src/schema.json", { version: 1 });
			await writeJson(projectDir, "src/other.json", { version: 2 });
			const existingDestination = join(projectDir, "dist/assets/schema.json");
			await mkdir(dirname(existingDestination), { recursive: true });
			await writeJson(projectDir, "dist/assets/schema.json", { version: 1 });
			const sourceStat = await stat(join(projectDir, "src/schema.json"));
			await utimes(
				existingDestination,
				sourceStat.atimeMs / 1000,
				sourceStat.mtimeMs / 1000,
			);

			const cleanup = await runTscAfter(
				[
					"--verbose",
					"--copy",
					"src/schema.json:assets/schema.json",
					"--copy",
					"src/other.json:assets/other.json",
				],
				{ cwd: projectDir },
			);

			expect(cleanup.stdout).toContain(
				toPlatformSep("Copied file: src/other.json -> dist/assets/other.json"),
			);
			expect(cleanup.stdout).toContain(
				toPlatformSep(
					"Skipped (up to date): src/schema.json -> dist/assets/schema.json",
				),
			);
		});
	});

	it("refuses a destination that is a resolveJsonModule output", async ({
		expect,
		task,
	}) => {
		await withProject(task, async (projectDir) => {
			await writeJson(projectDir, "src/schema.json", { version: 1 });
			await writeFile(
				join(projectDir, "src/lib.ts"),
				'import schema from "./schema.json";\nexport default schema;',
			);
			await mkdir(join(projectDir, "public"));
			await writeFile(join(projectDir, "public/schema.json"), "copy");
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					esModuleInterop: true,
					module: "commonjs",
					moduleResolution: "node",
					outDir: "dist",
					resolveJsonModule: true,
					rootDir: "src",
				},
			});

			await expect(listEmittedFiles(projectDir)).resolves.toContain(
				"dist/schema.json",
			);

			const before = await readTree(projectDir);

			const result = await runTscAfter(["--copy", "public:."], {
				allowFailure: true,
				cwd: projectDir,
			});

			expect(cliOutcome(result)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: toPlatformSep(
					"error: Refusing to copy to 'dist/schema.json': it is an output of the project.",
				),
			});
			await expect(readTree(projectDir)).resolves.toStrictEqual(before);
		});
	});

	it("refuses a directory source containing outDir without changing files", async ({
		expect,
		task,
	}) => {
		await withProject(task, async (projectDir) => {
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					outDir: "public/dist",
					rootDir: "src",
				},
			});
			await runTsc([], { cwd: projectDir });
			const before = await readTree(projectDir);

			const result = await runTscAfter(["--copy", "public:static"], {
				allowFailure: true,
				cwd: projectDir,
			});

			expect(cliOutcome(result)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: toPlatformSep(
					"error: Refusing to copy 'public': it contains outDir 'public/dist'.",
				),
			});
			await expect(readTree(projectDir)).resolves.toStrictEqual(before);
		});
	});

	it("refuses symbolic links inside a directory source without changing files", async ({
		expect,
		task,
	}) => {
		await withProject(task, async (projectDir) => {
			await runTsc([], { cwd: projectDir });
			await mkdir(join(projectDir, "public"));
			await writeFile(join(projectDir, "public/asset.txt"), "asset");
			const outsidePath = join(projectDir, "outside.txt");
			await writeFile(outsidePath, "outside");
			await symlink(outsidePath, join(projectDir, "public/linked.txt"));
			const before = await readTree(projectDir);

			const result = await runTscAfter(["--copy", "public:static"], {
				allowFailure: true,
				cwd: projectDir,
			});

			expect(cliOutcome(result)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: toPlatformSep(
					"error: Refusing to copy 'public': it contains 'public/linked.txt', which is a symbolic link.",
				),
			});
			await expect(readTree(projectDir)).resolves.toStrictEqual(before);
		});
	});

	it("refuses a source inside declarationDir", async ({ expect, task }) => {
		await withProject(task, async (projectDir) => {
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
			const before = await readTree(projectDir);

			const result = await runTscAfter(
				["--copy", "types/lib.d.ts:schema.d.ts"],
				{ allowFailure: true, cwd: projectDir },
			);

			expect(cliOutcome(result)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: toPlatformSep(
					"error: Refusing to copy 'types/lib.d.ts': it is inside declarationDir 'types'.",
				),
			});
			await expect(readTree(projectDir)).resolves.toStrictEqual(before);
		});
	});

	it("refuses a destination reached through a symbolic link", async ({
		expect,
		task,
	}) => {
		await withProject(task, async (projectDir) => {
			await runTsc([], { cwd: projectDir });
			await writeJson(projectDir, "src/schema.json", { version: 1 });
			const targetDir = join(projectDir, "outside");
			const linkPath = join(projectDir, "dist/assets");
			await mkdir(targetDir);
			await symlink(targetDir, linkPath, "junction");
			const before = await readTree(projectDir);

			const result = await runTscAfter(
				["--copy", "src/schema.json:assets/schema.json"],
				{ allowFailure: true, cwd: projectDir },
			);

			expect(cliOutcome(result)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: toPlatformSep(
					"error: Refusing to copy to 'dist/assets/schema.json': path component 'dist/assets' is a symbolic link.",
				),
			});
			await expect(readTree(projectDir)).resolves.toStrictEqual(before);
		});
	});

	it("applies noEmit refusals on copy-only runs", async ({ expect, task }) => {
		await withProject(task, async (projectDir) => {
			await writeJson(projectDir, "src/schema.json", { version: 1 });
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					noEmit: true,
					outDir: "dist",
					rootDir: "src",
				},
			});
			const before = await readTree(projectDir);

			const result = await runTscAfter(
				["--noClean", "--copy", "src/schema.json:schema.json"],
				{ allowFailure: true, cwd: projectDir },
			);

			expect(cliOutcome(result)).toMatchObject({
				exitCode: 1,
				hasStackTrace: false,
				stderr: expect.stringContaining(
					"Refusing to clean outDir because noEmit is enabled.",
				),
			});
			await expect(readTree(projectDir)).resolves.toStrictEqual(before);
		});
	});

	it("applies cleanup-root refusals on copy-only runs", async ({
		expect,
		task,
	}) => {
		await withProject(task, async (projectDir) => {
			await writeJson(projectDir, "src/schema.json", { version: 1 });
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					outDir: "linked/dist",
					rootDir: "src",
				},
			});
			const targetDir = join(projectDir, "actual-outDir");
			await mkdir(targetDir);
			await symlink(targetDir, join(projectDir, "linked"), "junction");
			const before = await readTree(projectDir);

			const result = await runTscAfter(
				["--noClean", "--copy", "src/schema.json:schema.json"],
				{ allowFailure: true, cwd: projectDir },
			);

			expect(cliOutcome(result)).toMatchObject({
				exitCode: 1,
				hasStackTrace: false,
				stderr: expect.stringContaining(
					toPlatformSep(
						"Refusing to clean outDir through a symbolic link: linked/dist.",
					),
				),
			});
			await expect(readTree(projectDir)).resolves.toStrictEqual(before);
		});
	});
});
