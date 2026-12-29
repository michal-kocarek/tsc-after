import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { describe, it } from "vitest";

import {
	TYPESCRIPT_7_0,
	typescriptVersion,
} from "../common/typescript/version.ts";
import { CLEAN_MODES, cliOutcome, runTscAfter, withCleanModes } from "./cli.ts";
import { pathExists, readTree, toPlatformSep, writeJson } from "./fs.ts";
import { createProject, e2eDir, ISOLATED_COMPILER_OPTIONS } from "./project.ts";

describe("outDir safety", { tags: ["extended"] }, () => {
	describe.runIf(typescriptVersion >= TYPESCRIPT_7_0)(
		"typescript 7 adapter",
		() => {
			// These cases cover the TypeScript 7 adapter, which is not used by older compilers.
			it.for(CLEAN_MODES)(
				"resolves a bare package config using TypeScript's parser ($mode)",
				async ({ args, mode }, { expect, task }) => {
					const projectDir = await createProject(task);
					await writeJson(projectDir, "tsconfig.json", {
						compilerOptions: {
							...ISOLATED_COMPILER_OPTIONS,
							outDir: "dist",
							rootDir: "src",
						},
						extends: "shared-config",
					});
					await writeJson(
						projectDir,
						"node_modules/shared-config/package.json",
						{
							tsconfig: "base.json",
						},
					);
					await writeJson(
						projectDir,
						"node_modules/shared-config/base.json",
						{},
					);
					await mkdir(join(projectDir, "dist"));
					await writeFile(join(projectDir, "dist/stale.js"), "stale");

					const cleanup = await runTscAfter(args, {
						cwd: projectDir,
					});

					expect(cleanup.exitCode).toBe(0);
					expect(cleanup.stderr).toBe("");
					expect(await pathExists(join(projectDir, "dist/stale.js"))).toBe(
						mode === "dry",
					);
					expect(
						await pathExists(
							join(projectDir, "node_modules/shared-config/base.json"),
						),
					).toBe(true);
				},
			);

			it.for(CLEAN_MODES)(
				"cleans a transitively extended config inside outDir ($mode)",
				async ({ args, mode }, { expect, task }) => {
					const projectDir = await createProject(task);
					await writeJson(projectDir, "tsconfig.json", {
						compilerOptions: {
							...ISOLATED_COMPILER_OPTIONS,
							outDir: "dist",
							rootDir: "src",
						},
						extends: ["./first.json"],
					});
					await writeJson(projectDir, "first.json", {
						extends: "./dist/base.json",
					});
					await writeJson(projectDir, "dist/base.json", {});
					await writeFile(join(projectDir, "dist/stale.js"), "keep");

					const cleanup = await runTscAfter(args, {
						cwd: projectDir,
					});

					expect(cleanup.exitCode).toBe(0);
					expect(cleanup.stderr).toBe("");
					expect(await pathExists(join(projectDir, "dist/base.json"))).toBe(
						mode === "dry",
					);
					expect(await pathExists(join(projectDir, "dist/stale.js"))).toBe(
						mode === "dry",
					);

					expect(
						cleanup.stdout.includes(
							toPlatformSep("Would remove file: dist/base.json"),
						),
					).toBe(mode === "dry");
				},
			);
		},
	);

	it("cleans with a package-based config when cwd is reached through a junction", async ({
		expect,
		task,
	}) => {
		const projectDir = await createProject(task);
		const linkedProjectDir = join(e2eDir, `${basename(projectDir)}-link`);
		await symlink(projectDir, linkedProjectDir, "junction");
		await writeJson(projectDir, "tsconfig.json", {
			extends: "shared-config",
		});
		await writeJson(projectDir, "node_modules/shared-config/package.json", {
			tsconfig: "config/tsconfig.json",
		});
		await writeJson(
			projectDir,
			"node_modules/shared-config/config/tsconfig.json",
			{
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					outDir: "../../../dist",
					rootDir: "../../../src",
				},
			},
		);
		const staleOutput = join(projectDir, "dist/stale.js");
		await mkdir(dirname(staleOutput), { recursive: true });
		await writeFile(staleOutput, "stale");

		const cleanup = await runTscAfter([], { cwd: linkedProjectDir });

		expect(cleanup.exitCode).toBe(0);
		expect(cleanup.stderr).toBe("");
		await expect(pathExists(staleOutput)).resolves.toBe(false);
	});

	it.for(CLEAN_MODES)(
		"refuses cleanup when noEmit is enabled ($mode)",
		async ({ args }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					noEmit: true,
					outDir: "dist",
					rootDir: "src",
				},
			});
			await writeFile(
				join(projectDir, "src/index.ts"),
				"export const value = 1;",
			);
			await mkdir(join(projectDir, "dist"));
			await writeFile(join(projectDir, "dist/index.js"), "previous output");
			const before = await readTree(projectDir);

			const cleanup = await runTscAfter(args, {
				allowFailure: true,
				cwd: projectDir,
			});

			expect(cliOutcome(cleanup)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: expect.stringContaining(
					"Refusing to clean outDir because noEmit is enabled.",
				),
			});
			expect(await readTree(projectDir)).toStrictEqual(before);
		},
	);

	it.for(CLEAN_MODES)(
		"keeps current outputs with noEmitOnError enabled ($mode)",
		async ({ args, mode }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					noEmitOnError: true,
					outDir: "dist",
					rootDir: "src",
				},
			});
			await writeFile(
				join(projectDir, "src/index.ts"),
				"export const value: number = 'invalid';",
			);
			await mkdir(join(projectDir, "dist"));
			await writeFile(join(projectDir, "dist/index.js"), "current output");
			await writeFile(join(projectDir, "dist/stale.js"), "stale output");

			const cleanup = await runTscAfter(args, {
				allowFailure: true,
				cwd: projectDir,
			});

			expect(cleanup.exitCode).toBe(0);
			expect(cleanup.stderr).toBe("");
			await expect(pathExists(join(projectDir, "dist/index.js"))).resolves.toBe(
				true,
			);
			await expect(pathExists(join(projectDir, "dist/stale.js"))).resolves.toBe(
				mode === "dry",
			);

			expect(
				cleanup.stdout.includes(
					toPlatformSep("Would remove file: dist/stale.js"),
				),
			).toBe(mode === "dry");
		},
	);

	it.for(CLEAN_MODES)(
		"cleans when the project config is inside outDir ($mode)",
		async ({ args, mode }, { expect, task }) => {
			const projectDir = await createProject(task);
			const configPath = join(projectDir, "dist/tsconfig.json");
			const configContents = JSON.stringify({
				compilerOptions: { outDir: ".", rootDir: "../src" },
				include: ["../src"],
			});
			const staleOutputPath = join(projectDir, "dist/stale.js");
			await mkdir(dirname(configPath), { recursive: true });
			await writeFile(configPath, configContents);
			await writeFile(staleOutputPath, "keep stale output\n");

			const cleanup = await runTscAfter([...args, "--project", "dist"], {
				cwd: projectDir,
			});

			expect(cleanup.exitCode).toBe(0);
			expect(cleanup.stderr).toBe("");
			expect(await pathExists(configPath)).toBe(mode === "dry");
			expect(await pathExists(staleOutputPath)).toBe(mode === "dry");

			expect(
				cleanup.stdout.includes(
					toPlatformSep("Would remove file: dist/tsconfig.json"),
				),
			).toBe(mode === "dry");
		},
	);

	it.for(CLEAN_MODES)(
		"does not treat a non-directory outDir as missing ($mode)",
		async ({ args }, { expect, task }) => {
			const projectDir = await createProject(task);
			const outDir = "not-a-directory";
			await writeFile(join(projectDir, outDir), "not a directory");
			await writeFile(
				join(projectDir, "tsconfig.json"),
				JSON.stringify({
					compilerOptions: { outDir, rootDir: "src" },
				}),
			);

			const before = await readTree(projectDir);
			const cleanup = await runTscAfter(args, {
				allowFailure: true,
				cwd: projectDir,
			});

			expect(cliOutcome(cleanup)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: expect.stringContaining(
					"Refusing to clean outDir 'not-a-directory': 'not-a-directory' is not a directory.",
				),
			});
			expect(cleanup.stdout).toContain("Using tsconfig: tsconfig.json");
			expect(await readTree(projectDir)).toStrictEqual(before);
		},
	);

	it.for(CLEAN_MODES)(
		"does not treat an outDir below a file as missing ($mode)",
		async ({ args }, { expect, task }) => {
			const projectDir = await createProject(task);
			const parentFile = "not-a-directory";
			const parentContents = "not a directory";
			const outDir = join(parentFile, "dist");
			await writeFile(join(projectDir, parentFile), parentContents);
			await writeFile(
				join(projectDir, "tsconfig.json"),
				JSON.stringify({
					compilerOptions: { outDir, rootDir: "src" },
				}),
			);

			const before = await readTree(projectDir);
			const cleanup = await runTscAfter(args, {
				allowFailure: true,
				cwd: projectDir,
			});

			expect(cliOutcome(cleanup)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: expect.stringContaining(
					toPlatformSep(
						"Refusing to clean outDir 'not-a-directory/dist': 'not-a-directory' is not a directory.",
					),
				),
			});
			expect(cleanup.stdout).toContain("Using tsconfig: tsconfig.json");
			expect(await readTree(projectDir)).toStrictEqual(before);
		},
	);

	it.for(CLEAN_MODES)(
		"refuses an inherited protected outDir without changing files ($mode)",
		async ({ args }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: { ...ISOLATED_COMPILER_OPTIONS, rootDir: "src" },
				extends: "./config/base.json",
			});
			await writeJson(projectDir, "config/base.json", {
				compilerOptions: { outDir: "../.cache/dist" },
			});
			await mkdir(join(projectDir, ".cache/dist"), { recursive: true });
			await writeFile(join(projectDir, ".cache/dist/stale.js"), "keep");
			const before = await readTree(projectDir);

			const cleanup = await runTscAfter(args, {
				allowFailure: true,
				cwd: projectDir,
			});

			expect(cliOutcome(cleanup)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: expect.stringContaining(
					toPlatformSep(
						"Refusing to clean outDir '.cache/dist': its path contains a dot-prefixed or 'node_modules' directory.",
					),
				),
			});
			expect(await readTree(projectDir)).toStrictEqual(before);
		},
	);

	it.for(
		withCleanModes([
			{
				name: "dot-prefixed outDir",
				outDir: ".build",
				root: ".build",
				rootName: "outDir",
			},
			{
				name: "nested dot-prefixed outDir",
				outDir: ".git/hooks",
				root: ".git/hooks",
				rootName: "outDir",
			},
			{
				name: "outDir inside node_modules",
				outDir: "node_modules/pkg",
				root: "node_modules/pkg",
				rootName: "outDir",
			},
			{
				declarationDir: "dist/.cache/types",
				name: "nested dot-prefixed declarationDir",
				outDir: "dist",
				root: "dist/.cache/types",
				rootName: "declarationDir",
			},
			{
				declarationDir: "vendor/node_modules/types",
				name: "declarationDir inside node_modules",
				outDir: "dist",
				root: "vendor/node_modules/types",
				rootName: "declarationDir",
			},
		]),
	)(
		"refuses $name without changing files ($mode)",
		async (
			{ args, declarationDir, outDir, root, rootName },
			{ expect, task },
		) => {
			const projectDir = await createProject(task);
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					declaration: true,
					declarationDir,
					outDir,
					rootDir: "src",
				},
			});
			await mkdir(join(projectDir, root), { recursive: true });
			await writeFile(join(projectDir, root, "stale.js"), "keep");
			await mkdir(join(projectDir, outDir), { recursive: true });
			await writeFile(join(projectDir, outDir, "other.js"), "keep");
			await writeFile(join(projectDir, "asset.txt"), "copy me");
			const before = await readTree(projectDir);

			const cleanup = await runTscAfter(
				[...args, "--copy", "asset.txt:copied.txt"],
				{
					allowFailure: true,
					cwd: projectDir,
				},
			);

			expect(cliOutcome(cleanup)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: expect.stringContaining(
					toPlatformSep(
						`Refusing to clean ${rootName} '${root}': its path contains a dot-prefixed or 'node_modules' directory.`,
					),
				),
			});
			expect(await readTree(projectDir)).toStrictEqual(before);
		},
	);

	it.for(
		withCleanModes([
			{
				gitPath: ".git/config",
				name: ".git directory in outDir",
				outDir: "dist",
				root: "dist",
				rootName: "outDir",
			},
			{
				gitPath: ".git",
				name: ".git file in outDir",
				outDir: "dist",
				root: "dist",
				rootName: "outDir",
			},
			{
				declarationDir: "dist/types",
				gitPath: ".git/config",
				name: ".git directory in declarationDir",
				outDir: "dist",
				root: "dist/types",
				rootName: "declarationDir",
			},
			{
				declarationDir: "types",
				gitPath: ".git",
				name: ".git file in declarationDir",
				outDir: "dist",
				root: "types",
				rootName: "declarationDir",
			},
		]),
	)(
		"refuses $name without changing files ($mode)",
		async (
			{ args, declarationDir, gitPath, outDir, root, rootName },
			{ expect, task },
		) => {
			const projectDir = await createProject(task);
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					declaration: true,
					declarationDir,
					outDir,
					rootDir: "src",
				},
			});
			await mkdir(dirname(join(projectDir, root, gitPath)), {
				recursive: true,
			});
			await writeFile(join(projectDir, root, gitPath), "keep git data");
			await mkdir(join(projectDir, outDir), { recursive: true });
			await writeFile(join(projectDir, outDir, "stale.js"), "keep");
			await writeFile(join(projectDir, "asset.txt"), "copy me");
			const before = await readTree(projectDir);

			const cleanup = await runTscAfter(
				[...args, "--copy", "asset.txt:copied.txt"],
				{
					allowFailure: true,
					cwd: projectDir,
				},
			);

			expect(cliOutcome(cleanup)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: expect.stringContaining(
					toPlatformSep(
						`Refusing to clean ${rootName} '${root}': it contains '.git'.`,
					),
				),
			});
			expect(await readTree(projectDir)).toStrictEqual(before);
		},
	);

	it.for(
		withCleanModes([
			{
				cwdDir: ".",
				declarationDir: undefined,
				keepFiles: [],
				kind: "missing",
				linkPath: "linked",
				name: "missing root under a symlink",
				outDir: "linked/dist",
				rootPath: "linked/dist",
				sourceFiles: [],
				targetDirPath: "target",
				targetExists: true,
			},
			{
				cwdDir: ".",
				declarationDir: undefined,
				keepFiles: [],
				kind: "dangling",
				linkPath: "dist",
				name: "dangling root symlink",
				outDir: "dist",
				rootPath: "dist",
				sourceFiles: [],
				targetDirPath: "target",
				targetExists: false,
			},
			{
				cwdDir: ".",
				declarationDir: "linked/types",
				keepFiles: ["dist/stale.js"],
				kind: "declaration",
				linkPath: "linked",
				name: "declarationDir under a symlink",
				outDir: "dist",
				rootPath: "linked/types",
				sourceFiles: [],
				targetDirPath: "target",
				targetExists: true,
			},
			{
				cwdDir: "nested",
				declarationDir: undefined,
				keepFiles: ["outside/dist/stale.js"],
				kind: "escape",
				linkPath: "linked",
				name: "symlink escaping cwd",
				outDir: "linked/dist",
				rootPath: "linked/dist",
				sourceFiles: ["nested/src/index.ts"],
				targetDirPath: "../outside",
				targetExists: true,
			},
		]),
	)(
		"refuses $name without changing files ($mode)",
		async (
			{
				args,
				cwdDir,
				declarationDir,
				keepFiles,
				kind,
				linkPath,
				outDir,
				rootPath,
				sourceFiles,
				targetDirPath,
				targetExists,
			},
			{ expect, task },
		) => {
			const projectDir = await createProject(task);
			const cwd = join(projectDir, cwdDir);
			const targetDir = join(cwd, targetDirPath);
			await mkdir(cwd, { recursive: true });
			await createTargetDir(targetDir, targetExists);
			for (const file of sourceFiles) {
				const filePath = join(projectDir, file);
				await mkdir(dirname(filePath), { recursive: true });
				await writeFile(filePath, "export const value = 1;");
			}
			for (const file of keepFiles) {
				const filePath = join(projectDir, file);
				await mkdir(dirname(filePath), { recursive: true });
				await writeFile(filePath, "keep");
			}
			await symlink(targetDir, join(cwd, linkPath), "dir");
			await writeJson(cwd, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					outDir,
					rootDir: "src",
					...(declarationDir === undefined
						? {}
						: { declaration: true, declarationDir }),
				},
			});
			const before = await readTree(projectDir);

			const cleanup = await runTscAfter(args, { allowFailure: true, cwd });

			expect(cliOutcome(cleanup)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: expect.stringContaining(
					toPlatformSep(
						`Refusing to clean ${kind === "declaration" ? "declarationDir" : "outDir"} through a symbolic link: ${rootPath}.`,
					),
				),
			});
			expect(await readTree(projectDir)).toStrictEqual(before);
			expect(await pathExists(join(projectDir, "outside/dist/stale.js"))).toBe(
				kind === "escape",
			);
		},
	);

	it("refuses to clean an outDir reached through a symbolic link", async ({
		expect,
		task,
	}) => {
		const projectDir = await createProject(task);
		const linkTarget = join(projectDir, "link-target");
		const staleOutput = join(linkTarget, "dist/stale.js");
		await mkdir(dirname(staleOutput), { recursive: true });
		await writeFile(staleOutput, "stale output");
		await symlink(linkTarget, join(projectDir, "linked"), "dir");
		await writeFile(
			join(projectDir, "tsconfig.json"),
			JSON.stringify({
				compilerOptions: { outDir: "linked/dist", rootDir: "src" },
			}),
		);
		const before = await readTree(projectDir);

		const cleanup = await runTscAfter([], {
			allowFailure: true,
			cwd: projectDir,
		});

		expect({
			exitCode: cleanup.exitCode,
			staleOutputExists: await pathExists(staleOutput),
			stderr: cleanup.stderr,
		}).toStrictEqual({
			exitCode: 1,
			staleOutputExists: true,
			stderr: expect.stringContaining(
				toPlatformSep(
					"Refusing to clean outDir through a symbolic link: linked/dist.",
				),
			),
		});
		await expect(readTree(projectDir)).resolves.toStrictEqual(before);
	});

	it.for(CLEAN_MODES)(
		"refuses to clean when outDir contains a listed source file ($mode)",
		async ({ args }, { expect, task }) => {
			const projectDir = await createProject(task);
			const configContents = JSON.stringify({
				compilerOptions: { outDir: "src", rootDir: "src" },
				files: ["src/index.ts"],
			});
			const configPath = join(projectDir, "tsconfig.json");
			const sourcePath = join(projectDir, "src/index.ts");
			const extraFilePath = join(projectDir, "src/README.md");
			const sourceContents = "export const source = true;\n";
			const extraFileContents = "Keep this project file.\n";
			await writeFile(configPath, configContents);
			await writeFile(sourcePath, sourceContents);
			await writeFile(extraFilePath, extraFileContents);
			const before = await readTree(projectDir);

			const cleanup = await runTscAfter(args, {
				allowFailure: true,
				cwd: projectDir,
			});

			expect(cliOutcome(cleanup)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: expect.stringContaining(
					toPlatformSep(
						"Refusing to clean outDir 'src': it contains source file 'src/index.ts'.",
					),
				),
			});
			expect(await readTree(projectDir)).toStrictEqual(before);
		},
	);

	it.for(CLEAN_MODES)(
		"refuses to clean when a source file resolves into outDir ($mode)",
		async ({ args }, { expect, task }) => {
			const projectDir = await createProject(task);
			const sourceDir = join(projectDir, "src");
			const realSourceDir = join(projectDir, "out/real");
			const realSourcePath = join(realSourceDir, "index.ts");
			const configContents = JSON.stringify({
				compilerOptions: {
					outDir: "out",
					preserveSymlinks: true,
					rootDir: "src",
				},
				files: ["src/index.ts"],
			});
			const configPath = join(projectDir, "tsconfig.json");
			const sourceContents = "export const source = true;\n";
			await rm(sourceDir, { recursive: true });
			await mkdir(realSourceDir, { recursive: true });
			await writeFile(realSourcePath, sourceContents);
			await symlink(realSourceDir, sourceDir, "dir");
			await writeFile(configPath, configContents);
			const before = await readTree(projectDir);

			const cleanup = await runTscAfter(args, {
				allowFailure: true,
				cwd: projectDir,
			});

			expect(cliOutcome(cleanup)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: expect.stringContaining(
					"Refusing to clean outDir 'out': it contains source file",
				),
			});
			expect(await readTree(projectDir)).toStrictEqual(before);
		},
	);

	it.for(CLEAN_MODES)(
		"refuses to clean when outDir contains an imported-only source ($mode)",
		async ({ args }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					outDir: "out",
					rootDir: ".",
				},
				files: ["src/index.ts"],
			});
			await mkdir(join(projectDir, "out"));
			await writeFile(
				join(projectDir, "src/index.ts"),
				'import "../out/imported";\n',
			);
			await writeFile(
				join(projectDir, "out/imported.ts"),
				"export const imported = true;\n",
			);
			const before = await readTree(projectDir);

			const cleanup = await runTscAfter(args, {
				allowFailure: true,
				cwd: projectDir,
			});

			expect(cliOutcome(cleanup)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: expect.stringContaining(
					toPlatformSep(
						"Refusing to clean outDir 'out': it contains source file 'out/imported.ts'.",
					),
				),
			});
			expect(await readTree(projectDir)).toStrictEqual(before);
		},
	);

	it.for(CLEAN_MODES)(
		"refuses to clean when outDir contains a paths-alias source ($mode)",
		async ({ args }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					baseUrl: ".",
					outDir: "out",
					paths: { "@source": ["out/aliased.ts"] },
					rootDir: ".",
				},
				files: ["src/index.ts"],
			});
			await mkdir(join(projectDir, "out"));
			await writeFile(
				join(projectDir, "src/index.ts"),
				'import { value } from "@source";\nconsole.log(value);\n',
			);
			await writeFile(
				join(projectDir, "out/aliased.ts"),
				"export const value = true;\n",
			);
			const before = await readTree(projectDir);

			const cleanup = await runTscAfter(args, {
				allowFailure: true,
				cwd: projectDir,
			});

			expect(cliOutcome(cleanup)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: expect.stringContaining(
					toPlatformSep(
						"Refusing to clean outDir 'out': it contains source file 'out/aliased.ts'.",
					),
				),
			});
			expect(await readTree(projectDir)).toStrictEqual(before);
		},
	);

	it.for(CLEAN_MODES)(
		"refuses to clean when outDir contains an imported declaration file ($mode)",
		async ({ args }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					outDir: "out",
					rootDir: ".",
				},
				files: ["src/index.ts"],
			});
			await mkdir(join(projectDir, "out"));
			await writeFile(
				join(projectDir, "src/index.ts"),
				'import type { Value } from "../out/types";\nconst value: Value = { text: "value" };\nconsole.log(value);\n',
			);
			await writeFile(
				join(projectDir, "out/types.d.ts"),
				"export interface Value { text: string }\n",
			);
			const before = await readTree(projectDir);

			const cleanup = await runTscAfter(args, {
				allowFailure: true,
				cwd: projectDir,
			});

			expect(cliOutcome(cleanup)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: expect.stringContaining(
					toPlatformSep(
						"Refusing to clean outDir 'out': it contains source file 'out/types.d.ts'.",
					),
				),
			});
			expect(await readTree(projectDir)).toStrictEqual(before);
		},
	);

	it.for(CLEAN_MODES)(
		"refuses to clean when declarationDir contains a program source ($mode)",
		async ({ args }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					declaration: true,
					declarationDir: "types",
					outDir: "dist",
					rootDir: ".",
				},
				files: ["src/index.ts"],
			});
			await writeFile(
				join(projectDir, "src/index.ts"),
				'import "../types/source";\n',
			);
			await mkdir(join(projectDir, "types"), { recursive: true });
			await writeFile(
				join(projectDir, "types/source.ts"),
				"export const value = true;\n",
			);
			await mkdir(join(projectDir, "dist"));
			await writeFile(join(projectDir, "dist/stale.js"), "keep");
			const before = await readTree(projectDir);

			const cleanup = await runTscAfter(args, {
				allowFailure: true,
				cwd: projectDir,
			});

			expect(cliOutcome(cleanup)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: expect.stringContaining(
					toPlatformSep(
						"Refusing to clean declarationDir 'types': it contains source file 'types/source.ts'.",
					),
				),
			});
			expect(await readTree(projectDir)).toStrictEqual(before);
		},
	);

	it.for(CLEAN_MODES)(
		"cleans an extended config under declarationDir ($mode)",
		async ({ args, mode }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeJson(projectDir, "types/base.json", {});
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					declaration: true,
					declarationDir: "types",
					outDir: "dist",
					rootDir: "src",
				},
				extends: "./types/base.json",
			});
			await mkdir(join(projectDir, "dist"));
			await writeFile(join(projectDir, "dist/stale.js"), "keep");

			const cleanup = await runTscAfter(args, {
				cwd: projectDir,
			});

			expect(cleanup.exitCode).toBe(0);
			expect(cleanup.stderr).toBe("");
			expect(await pathExists(join(projectDir, "types/base.json"))).toBe(
				mode === "dry",
			);

			expect(
				cleanup.stdout.includes(
					toPlatformSep("Would remove file: types/base.json"),
				),
			).toBe(mode === "dry");
		},
	);

	it.for(
		withCleanModes([
			{
				declarationDir: "../outside",
				name: "outside current working directory",
			},
			{ declarationDir: ".", name: "containing current working directory" },
		]),
	)(
		"refuses declarationDir $name ($mode)",
		async ({ args, declarationDir }, { expect, task }) => {
			const projectDir = await createProject(task);
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					declaration: true,
					declarationDir,
					outDir: "dist",
					rootDir: "src",
				},
				files: ["src/index.ts"],
			});
			await mkdir(join(projectDir, "dist"), { recursive: true });
			await writeFile(join(projectDir, "dist/stale.js"), "stale");
			const before = await readTree(projectDir);

			const cleanup = await runTscAfter(args, {
				allowFailure: true,
				cwd: projectDir,
			});

			expect(cliOutcome(cleanup)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: expect.stringContaining(
					"Refusing to traverse outside safe paths containing tsconfig to process declarationDir.",
				),
			});
			expect(await readTree(projectDir)).toStrictEqual(before);
		},
	);

	it.for(CLEAN_MODES)(
		"refuses to clean declarationDir through a symbolic link ($mode)",
		async ({ args }, { expect, task }) => {
			const projectDir = await createProject(task);
			await mkdir(join(projectDir, "types-target"));
			await writeFile(join(projectDir, "types-target/stale.d.ts"), "stale");
			await symlink(
				join(projectDir, "types-target"),
				join(projectDir, "types-link"),
				"dir",
			);
			await mkdir(join(projectDir, "dist"));
			await writeFile(join(projectDir, "dist/stale.js"), "keep");
			await writeJson(projectDir, "tsconfig.json", {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					declaration: true,
					declarationDir: "types-link",
					outDir: "dist",
					rootDir: "src",
				},
			});
			const before = await readTree(projectDir);

			const cleanup = await runTscAfter(args, {
				allowFailure: true,
				cwd: projectDir,
			});

			expect(cliOutcome(cleanup)).toStrictEqual({
				exitCode: 1,
				hasStackTrace: false,
				stderr: expect.stringContaining(
					"Refusing to clean declarationDir through a symbolic link: types-link.",
				),
			});
			expect(await readTree(projectDir)).toStrictEqual(before);
		},
	);

	it.for(CLEAN_MODES)(
		"cleans an extended config under outDir ($mode)",
		async ({ args, mode }, { expect, task }) => {
			const projectDir = await createProject(task);
			const extendedConfigPath = join(projectDir, "dist/base.json");
			const configPath = join(projectDir, "tsconfig.json");
			const extendedConfigContents = JSON.stringify({ compilerOptions: {} });
			const configContents = JSON.stringify({
				compilerOptions: { outDir: "dist", rootDir: "src" },
				extends: "./dist/base.json",
			});
			await mkdir(dirname(extendedConfigPath), { recursive: true });
			await writeFile(extendedConfigPath, extendedConfigContents);
			await writeFile(configPath, configContents);

			const cleanup = await runTscAfter(args, {
				cwd: projectDir,
			});

			expect(cleanup.exitCode).toBe(0);
			expect(cleanup.stderr).toBe("");
			expect(await pathExists(extendedConfigPath)).toBe(mode === "dry");

			expect(
				cleanup.stdout.includes(
					toPlatformSep("Would remove file: dist/base.json"),
				),
			).toBe(mode === "dry");
		},
	);
});

async function createTargetDir(
	targetDir: string,
	targetExists: boolean,
): Promise<void> {
	if (targetExists) {
		await mkdir(targetDir, { recursive: true });
	}
}
