import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, it } from "vitest";

import { typescriptVersion } from "../common/typescript/version.ts";
import { listEmittedFiles, runTsc, runTscAfter } from "./cli.ts";
import { pathExists, readTree, toPlatformSep, writeJson } from "./fs.ts";
import {
	createProject,
	ISOLATED_COMPILER_OPTIONS,
	repositoryRoot,
} from "./project.ts";

interface EmittedLayout {
	/** Relative directory names of cleanup roots expected in the `tsc-after` summary; omitted to skip checking roots. */
	cleanupRoots?: string[];
	/** Compiler options merged over the shared isolated options and `outDir`. */
	compilerOptions?: Record<string, unknown>;
	/** Exact emitted paths expected after `tsc` runs; checked by scanning `dist`. */
	expectedEmittedFiles?: string[];
	/** Suffixes for which at least one emitted path is expected after `tsc` runs. */
	expectedEmittedFileSuffixes?: string[];
	/** Project-relative paths passed as the `files` entry in `tsconfig.json`. */
	files?: string[];
	/** Optional fixture directory used to initialize the test project. */
	fixtureDir?: string;
	/** Project-relative paths passed as the `include` entry in `tsconfig.json`. */
	include?: string[];
	/** Case name used in the test title. */
	name: string;
	/** Project-relative files written before compiling; contents are checked after cleanup. */
	sourceFiles: Record<string, string>;
	/** Additional stale output paths created after `tsc` and expected removed by `tsc-after`. */
	staleFiles?: string[];
}

const defaultRootDirLayouts: EmittedLayout[] = [
	{
		include: ["src"],
		name: "single source directory without rootDir",
		sourceFiles: { "src/lib.ts": "export const value = 1;" },
	},
	{
		compilerOptions: { allowJs: true },
		expectedEmittedFileSuffixes: ["helper.js", "lib.js"],
		include: ["src"],
		name: "allowJs",
		sourceFiles: {
			"src/helper.js": "export const helper = true;",
			"src/lib.ts": "export const value = 1;",
		},
	},
	{
		compilerOptions: { jsx: "preserve" },
		expectedEmittedFileSuffixes: [".jsx"],
		files: ["src/component.tsx", "src/lib.ts"],
		name: "JSX preserve",
		sourceFiles: {
			"src/component.tsx": "export const view = <div />;",
			"src/lib.ts": "export const value = 1;",
		},
	},
	{
		compilerOptions: { jsx: "react-native" },
		expectedEmittedFileSuffixes: [".js"],
		files: ["src/component.tsx"],
		name: "JSX react-native",
		sourceFiles: { "src/component.tsx": "export const view = <div />;" },
	},
	{
		compilerOptions: {
			declaration: true,
			declarationMap: true,
			sourceMap: true,
		},
		expectedEmittedFileSuffixes: [".js", ".js.map", ".d.ts", ".d.ts.map"],
		include: ["src"],
		name: "declaration, declarationMap, and sourceMap",
		sourceFiles: { "src/lib.ts": "export const value = 1;" },
	},
	{
		compilerOptions: { allowJs: true, declaration: true, jsx: "react" },
		expectedEmittedFileSuffixes: [".js", ".d.ts"],
		files: ["src/component.jsx"],
		name: "allowJs JSX transformed with declarations",
		sourceFiles: { "src/component.jsx": "export const view = <div />;" },
		staleFiles: ["dist/stale.jsx"],
	},
	{
		compilerOptions: { allowJs: true, declaration: true, jsx: "preserve" },
		expectedEmittedFileSuffixes: [".jsx", ".d.ts"],
		files: ["src/component.jsx"],
		name: "allowJs JSX preserved with declarations",
		sourceFiles: { "src/component.jsx": "export const view = <div />;" },
		staleFiles: ["dist/stale.jsx", "dist/stale.jsx.map"],
	},
	{
		compilerOptions: { jsx: "preserve", sourceMap: true },
		expectedEmittedFileSuffixes: [".jsx", ".jsx.map"],
		files: ["src/component.tsx"],
		name: "TSX preserved with sourceMap",
		sourceFiles: { "src/component.tsx": "export const view = <div />;" },
		staleFiles: ["dist/stale.jsx", "dist/stale.jsx.map"],
	},
	{
		compilerOptions: {
			declaration: true,
			jsx: "react",
			sourceMap: true,
		},
		expectedEmittedFileSuffixes: [".js", ".js.map", ".d.ts"],
		files: ["src/component.tsx"],
		name: "TSX transformed with declarations and sourceMap",
		sourceFiles: { "src/component.tsx": "export const view = <div />;" },
	},
	{
		compilerOptions: {
			allowJs: true,
			declaration: true,
			declarationMap: true,
			sourceMap: true,
		},
		expectedEmittedFileSuffixes: [".js", ".js.map", ".d.ts", ".d.ts.map"],
		files: ["src/lib.js"],
		name: "allowJs declarations and maps",
		sourceFiles: { "src/lib.js": "export const value = 1;" },
		staleFiles: ["dist/stale.d.ts.map"],
	},
	{
		compilerOptions: { inlineSourceMap: true },
		expectedEmittedFileSuffixes: [".js"],
		include: ["src"],
		name: "inlineSourceMap",
		sourceFiles: { "src/lib.ts": "export const value = 1;" },
		staleFiles: ["dist/src/lib.js.map"],
	},
	{
		expectedEmittedFileSuffixes: [".js"],
		files: ["src/types.d.ts", "src/lib.ts"],
		name: "declaration source emits nothing",
		sourceFiles: {
			"src/lib.ts": "export const value = 1;",
			"src/types.d.ts": "export interface Types { value: string; }",
		},
		staleFiles: ["dist/types.js"],
	},
];

const emittedLayouts: EmittedLayout[] = [
	{
		compilerOptions: { rootDir: "src" },
		include: ["src"],
		name: "rootDir baseline",
		sourceFiles: { "src/lib.ts": "export const value = 1;" },
	},
	{
		cleanupRoots: ["dist", "types"],
		compilerOptions: {
			declaration: true,
			declarationDir: "types",
			rootDir: "src",
		},
		expectedEmittedFileSuffixes: [".js", ".d.ts"],
		include: ["src"],
		name: "declarationDir outside outDir",
		sourceFiles: { "src/lib.ts": "export const value = 1;" },
		staleFiles: ["types/.tsc-after-stale.d.ts"],
	},
	{
		cleanupRoots: ["dist", "types"],
		compilerOptions: {
			declaration: true,
			declarationDir: "types",
			declarationMap: true,
			rootDir: "src",
		},
		expectedEmittedFileSuffixes: [".js", ".d.ts", ".d.ts.map"],
		include: ["src"],
		name: "declarationDir with declarationMap",
		sourceFiles: { "src/lib.ts": "export const value = 1;" },
		staleFiles: ["types/.tsc-after-stale.d.ts.map"],
	},
	{
		cleanupRoots: ["dist"],
		compilerOptions: {
			declaration: true,
			declarationDir: "dist/types",
			rootDir: "src",
		},
		expectedEmittedFileSuffixes: [".js", ".d.ts"],
		include: ["src"],
		name: "declarationDir nested in outDir",
		sourceFiles: { "src/lib.ts": "export const value = 1;" },
		staleFiles: ["dist/types/.tsc-after-stale.d.ts"],
	},
	{
		cleanupRoots: ["dist/js", "dist"],
		compilerOptions: {
			declaration: true,
			declarationDir: "dist",
			outDir: "dist/js",
			rootDir: "src",
		},
		expectedEmittedFileSuffixes: [".js", ".d.ts"],
		include: ["src"],
		name: "declarationDir containing outDir",
		sourceFiles: { "src/lib.ts": "export const value = 1;" },
		staleFiles: ["dist/.tsc-after-stale.d.ts", "dist/js/.tsc-after-stale.js"],
	},
	{
		compilerOptions: { incremental: true, rootDir: "src" },
		expectedEmittedFileSuffixes: [".tsbuildinfo"],
		include: ["src"],
		name: "incremental with .tsbuildinfo file outside outDir",
		sourceFiles: { "src/lib.ts": "export const value = 1;" },
		staleFiles: ["dist/tsconfig.tsbuildinfo"],
	},
	{
		compilerOptions: { incremental: true },
		expectedEmittedFileSuffixes: [".tsbuildinfo"],
		include: ["src"],
		name: "incremental with .tsbuildinfo file in outDir",
		sourceFiles: { "src/lib.ts": "export const value = 1;" },
	},
	{
		compilerOptions: { composite: true },
		expectedEmittedFileSuffixes: [".tsbuildinfo"],
		include: ["src"],
		name: "composite",
		sourceFiles: { "src/lib.ts": "export const value = 1;" },
	},
	{
		compilerOptions: {
			incremental: true,
			rootDir: "src",
			tsBuildInfoFile: "dist/state/build.json",
		},
		expectedEmittedFileSuffixes: ["state/build.json"],
		include: ["src"],
		name: "configured .tsbuildinfo file path in outDir",
		sourceFiles: { "src/lib.ts": "export const value = 1;" },
		staleFiles: ["dist/state/previous.json", "dist/tsconfig.tsbuildinfo"],
	},
	{
		cleanupRoots: ["dist", "types"],
		compilerOptions: {
			composite: true,
			declarationDir: "types",
			rootDir: "src",
		},
		expectedEmittedFileSuffixes: [".d.ts", ".tsbuildinfo"],
		include: ["src"],
		name: "composite with declarationDir",
		sourceFiles: { "src/lib.ts": "export const value = 1;" },
		staleFiles: ["types/.tsc-after-stale.d.ts"],
	},
	...defaultRootDirLayouts,
	{
		compilerOptions: {
			checkJs: true,
			declaration: true,
			declarationMap: true,
			rootDir: "src",
			sourceMap: true,
		},
		expectedEmittedFileSuffixes: [
			"helper.js",
			"helper.js.map",
			"helper.d.ts",
			"helper.d.ts.map",
		],
		include: ["src"],
		name: "checkJs without allowJs: preserves JavaScript, declarations, and maps",
		sourceFiles: {
			"src/a.ts": "export const value = 1;",
			"src/helper.js": "export const helper = true;",
		},
	},
	{
		expectedEmittedFileSuffixes: ["src/lib.js", "scripts/tool.js"],
		include: ["src", "scripts"],
		name: "multiple source directories without rootDir",
		sourceFiles: {
			"scripts/tool.ts": "export const tool = true;",
			"src/lib.ts": "export const value = 1;",
		},
	},
	{
		expectedEmittedFileSuffixes: ["src/index.js", "lib/value.js"],
		fixtureDir: join(repositoryRoot, "src/__tests__/fixtures/multi-root"),
		include: ["src", "scripts"],
		name: "multi-root fixture without rootDir",
		sourceFiles: {},
	},
	{
		expectedEmittedFileSuffixes: ["src/lib.js", "build.js"],
		include: ["src", "build.ts"],
		name: "directory and single-file include",
		sourceFiles: {
			"build.ts": "export const build = true;",
			"src/lib.ts": "export const value = 1;",
		},
	},
	{
		compilerOptions: { rootDir: "." },
		include: ["src", "scripts"],
		name: "multiple source directories with rootDir",
		sourceFiles: {
			"scripts/tool.ts": "export const tool = true;",
			"src/lib.ts": "export const value = 1;",
		},
	},
	{
		compilerOptions: { rootDir: "." },
		files: ["src/index.ts"],
		fixtureDir: join(
			repositoryRoot,
			"src/__tests__/fixtures/imports-outside-include",
		),
		name: "files root with imported file outside include",
		sourceFiles: {},
	},
	{
		compilerOptions: {
			baseUrl: ".",
			paths: { "@lib/*": ["lib/*"] },
			rootDir: ".",
		},
		files: ["src/index.ts"],
		name: "paths alias to file outside include",
		sourceFiles: {
			"lib/value.ts": "export const value = 1;",
			"src/index.ts": 'import { value } from "@lib/value"; export { value };',
		},
	},
	{
		compilerOptions: {
			esModuleInterop: true,
			module: "commonjs",
			moduleResolution: "node",
			resolveJsonModule: true,
			rootDir: ".",
		},
		expectedEmittedFileSuffixes: ["data/config.json", "src/index.js"],
		files: ["src/index.ts"],
		name: "imported JSON outside include",
		sourceFiles: {
			"data/config.json": '{"value":1}',
			"src/index.ts":
				'import config from "../data/config.json"; export default config;',
		},
	},
	{
		compilerOptions: { rootDir: "." },
		include: ["src", "build.ts"],
		name: "directory and single-file include with rootDir",
		sourceFiles: {
			"build.ts": "export const build = true;",
			"src/lib.ts": "export const value = 1;",
		},
	},
	...(typescriptVersion >= 4_500_000
		? [
				{
					compilerOptions: {
						allowJs: true,
						declaration: true,
						declarationMap: true,
						rootDir: "src",
					},
					expectedEmittedFileSuffixes: [".d.mts", ".d.cts"],
					files: ["src/module.mjs", "src/module.cjs"],
					name: "declarations for .mjs and .cjs",
					sourceFiles: {
						"src/module.cjs": "exports.commonJs = true;",
						"src/module.mjs": "export const esm = true;",
					},
				},
				{
					compilerOptions: {
						declaration: true,
						declarationMap: true,
						sourceMap: true,
					},
					expectedEmittedFileSuffixes: [
						".mjs",
						".cjs",
						".d.mts",
						".d.cts",
						".mjs.map",
						".cjs.map",
						".d.mts.map",
						".d.cts.map",
					],
					files: ["src/module.mts", "src/module.cts"],
					name: ".mts and .cts with declarations and maps",
					sourceFiles: {
						"src/module.cts": "export const commonJs = true;",
						"src/module.mts": "export const esm = true;",
					},
					staleFiles: [
						"dist/stale.d.mts",
						"dist/stale.d.cts",
						"dist/stale.mjs.map",
						"dist/stale.cjs.map",
					],
				},
			]
		: []),
	...(typescriptVersion >= 5_300_000
		? [
				{
					compilerOptions: {
						allowArbitraryExtensions: true,
						declaration: true,
						module: "esnext",
						rootDir: "src",
					},
					expectedEmittedFiles: ["dist/main.d.ts", "dist/main.js"],
					files: ["src/image.d.png.ts", "src/main.ts", "src/styles.d.css.ts"],
					name: "TypeScript does not copy CSS and PNG assets imported with import attributes",
					sourceFiles: {
						"src/image.d.png.ts":
							"declare const image: Uint8Array; export default image;",
						"src/image.png": "image bytes",
						"src/main.ts":
							'import image from "./image.png" with { type: "bytes" }; import styles from "./styles.css" with { type: "css" }; void image; void styles;',
						"src/styles.css": "body { color: red; }",
						"src/styles.d.css.ts":
							"declare const styles: string; export default styles;",
					},
					staleFiles: ["dist/image.png", "dist/styles.css"],
				},
			]
		: []),
	...(typescriptVersion >= 7_001_002
		? [
				{
					compilerOptions: {
						declaration: true,
						module: "esnext",
						rootDir: "src",
					},
					expectedEmittedFiles: ["dist/main.d.ts", "dist/main.js"],
					files: ["src/assets.d.ts", "src/main.ts"],
					name: "TypeScript does not copy CSS and PNG assets typed by import attributes",
					sourceFiles: {
						"src/assets.d.ts": [
							'declare module "*" with { type: "bytes" } {',
							"const content: Uint8Array;",
							"export default content;",
							"}",
							'declare module "*" with { type: "css" } {',
							"const content: CSSStyleSheet;",
							"export default content;",
							"}",
						].join("\n"),
						"src/image.png": "image bytes",
						"src/main.ts":
							'import image from "./image.png" with { type: "bytes" }; import styles from "./styles.css" with { type: "css" }; void image; void styles;',
						"src/styles.css": "body { color: red; }",
					},
					staleFiles: ["dist/image.png", "dist/styles.css"],
				},
			]
		: []),
	...(typescriptVersion >= 5_000_000
		? [
				{
					files: ["src/app.d.css.ts", "src/lib.ts"],
					name: "declaration source with arbitrary extension",
					sourceFiles: {
						"src/app.d.css.ts": "export interface CssModule { value: string; }",
						"src/lib.ts": "export const value = 1;",
					},
					staleFiles: ["dist/app.d.css.js"],
				},
			]
		: []),
	{
		compilerOptions: {
			declaration: true,
			declarationMap: true,
			emitDeclarationOnly: true,
			rootDir: "src",
		},
		expectedEmittedFileSuffixes: [".d.ts", ".d.ts.map"],
		include: ["src"],
		name: "emitDeclarationOnly with declarationMap",
		sourceFiles: { "src/lib.ts": "export const value = 1;" },
		staleFiles: ["dist/lib.js", "dist/lib.js.map"],
	},
	{
		compilerOptions: {
			declaration: true,
			declarationMap: true,
			emitDeclarationOnly: true,
			esModuleInterop: true,
			module: "commonjs",
			moduleResolution: "node",
			resolveJsonModule: true,
			rootDir: ".",
		},
		expectedEmittedFiles: [
			"dist/src/index.d.ts",
			"dist/src/index.d.ts.map",
			"dist/src/lib.d.ts",
			"dist/src/lib.d.ts.map",
		],
		files: ["src/index.ts", "src/lib.ts"],
		name: "emitDeclarationOnly with imported JSON",
		sourceFiles: {
			"data/config.json": '{"value":1}',
			"src/index.ts":
				'import config from "../data/config.json"; export default config;',
			"src/lib.ts": "export const value = 1;",
		},
		staleFiles: [
			"dist/data/config.json",
			"dist/src/index.js",
			"dist/src/lib.js",
		],
	},
];

const STALE_FILES = [
	"dist/.tsc-after-stale-root.js",
	"dist/src/.tsc-after-stale-nested.js",
	"dist/extra/deep/.tsc-after-stale-deep.js",
];

describe("emitted output layouts", { tags: ["extended"] }, () => {
	it("reports empty separate cleanup roots", async ({ expect, task }) => {
		const projectDir = await createProject(task);
		await writeJson(projectDir, "tsconfig.json", {
			compilerOptions: {
				...ISOLATED_COMPILER_OPTIONS,
				declaration: true,
				declarationDir: "types",
				outDir: "dist",
				rootDir: "src",
			},
			include: ["src"],
		});
		await listEmittedFiles(projectDir);

		const cleanup = await runTscAfter([], { cwd: projectDir });

		expect(cleanup.stdout).toContain("Nothing to remove from dist");
		expect(cleanup.stdout).toContain("Nothing to remove from types");
	});

	it.for(emittedLayouts)(
		"matches tsc output for $name",
		async (layout, { expect, task }) => {
			const projectDir = await createProject(
				task,
				layout.fixtureDir === undefined
					? {}
					: { fixtureDir: layout.fixtureDir },
			);
			for (const [fileName, contents] of Object.entries(layout.sourceFiles)) {
				const filePath = join(projectDir, fileName);
				await mkdir(dirname(filePath), { recursive: true });
				await writeFile(filePath, contents);
			}

			const tsconfig = {
				compilerOptions: {
					...ISOLATED_COMPILER_OPTIONS,
					outDir: "dist",
					...layout.compilerOptions,
				},
				...(layout.files === undefined ? {} : { files: layout.files }),
				...(layout.include === undefined ? {} : { include: layout.include }),
			};
			await writeJson(projectDir, "tsconfig.json", tsconfig);

			const expectedEmittedFiles = layout.expectedEmittedFiles;
			const outDirExistsBeforeListing = await pathExists(
				join(projectDir, "dist"),
			);
			const listedEmittedFiles = await listEmittedFiles(projectDir);
			// TypeScript 4.2–5.3 emits files for this layout but does not list them.
			const emittedFiles =
				expectedEmittedFiles === undefined
					? listedEmittedFiles
					: Object.keys(await readTree(projectDir))
							.filter((fileName) => fileName.startsWith("dist/"))
							.sort();

			expect(
				expectedEmittedFiles === undefined || !outDirExistsBeforeListing,
			).toBe(true);
			expect(emittedFiles).toStrictEqual(expectedEmittedFiles ?? emittedFiles);

			for (const suffix of layout.expectedEmittedFileSuffixes ?? []) {
				expect(
					emittedFiles.some((fileName) => fileName.endsWith(suffix)),
					`Expected tsc to emit an output ending in ${suffix}`,
				).toBe(true);
			}

			const staleFiles = [...STALE_FILES, ...(layout.staleFiles ?? [])];
			for (const fileName of staleFiles) {
				const filePath = join(projectDir, fileName);
				await mkdir(dirname(filePath), { recursive: true });
				await writeFile(filePath, "stale");
			}

			expect(emittedFiles.length).toBeGreaterThan(0);

			const sourceContents: string[] = [];
			for (const fileName of Object.keys(layout.sourceFiles)) {
				sourceContents.push(await readFile(join(projectDir, fileName), "utf8"));
			}
			const configContents = await readFile(
				join(projectDir, "tsconfig.json"),
				"utf8",
			);
			const cleanup = await runTscAfter([], { cwd: projectDir });

			expect({
				exitCode: cleanup.exitCode,
				stderr: cleanup.stderr,
			}).toStrictEqual({
				exitCode: 0,
				stderr: "",
			});

			const summaryLines = cleanup.stdout
				.split("\n")
				.filter((line) => line.startsWith("tsc-after:"));

			expect(
				layout.cleanupRoots === undefined ||
					(summaryLines.length === layout.cleanupRoots.length &&
						layout.cleanupRoots.every((cleanupRoot) =>
							summaryLines.some((line) =>
								line.endsWith(`from ${toPlatformSep(cleanupRoot)}`),
							),
						)),
			).toBe(true);

			for (const fileName of emittedFiles) {
				await expect(
					pathExists(join(projectDir, fileName)),
					`Expected emitted output to remain after cleanup: ${fileName}`,
				).resolves.toBe(true);
			}

			for (const fileName of staleFiles) {
				await expect(pathExists(join(projectDir, fileName))).resolves.toBe(
					false,
				);
			}

			const sourceContentsAfterCleanup: string[] = [];
			for (const fileName of Object.keys(layout.sourceFiles)) {
				sourceContentsAfterCleanup.push(
					await readFile(join(projectDir, fileName), "utf8"),
				);
			}

			expect(sourceContentsAfterCleanup).toStrictEqual(sourceContents);
			await expect(
				readFile(join(projectDir, "tsconfig.json"), "utf8"),
			).resolves.toBe(configContents);
		},
	);

	it("does not emit JavaScript when allowJs is explicitly false with checkJs", async ({
		expect,
		task,
	}) => {
		const projectDir = await createProject(task);
		await writeFile(
			join(projectDir, "src/helper.js"),
			"export const helper = true;",
		);
		await writeJson(projectDir, "tsconfig.json", {
			compilerOptions: {
				...ISOLATED_COMPILER_OPTIONS,
				allowJs: false,
				checkJs: true,
				outDir: "dist",
				rootDir: "src",
			},
			include: ["src"],
		});

		const result = await runTsc([], { allowFailure: true, cwd: projectDir });

		expect(result.exitCode).not.toBe(0);
		expect(result.stdout).toContain("TS5052");
		await expect(pathExists(join(projectDir, "dist/helper.js"))).resolves.toBe(
			false,
		);
	});

	it("accepts inherited rootDir", async ({ expect, task }) => {
		const projectDir = await createProject(task);
		await writeJson(projectDir, "base.json", {
			compilerOptions: { rootDir: "src" },
		});
		await writeJson(projectDir, "tsconfig.json", {
			compilerOptions: { ...ISOLATED_COMPILER_OPTIONS, outDir: "dist" },
			extends: "./base.json",
			include: ["src"],
		});
		const emittedFiles = await listEmittedFiles(projectDir);

		expect(emittedFiles.length).toBeGreaterThan(0);

		await writeFile(join(projectDir, "dist/stale.js"), "stale");

		const cleanup = await runTscAfter([], { cwd: projectDir });

		expect(cleanup.exitCode).toBe(0);

		for (const fileName of emittedFiles) {
			await expect(pathExists(join(projectDir, fileName))).resolves.toBe(true);
		}

		await expect(pathExists(join(projectDir, "dist/stale.js"))).resolves.toBe(
			false,
		);
	});

	it("matches tsc output for a nested project with inherited relative paths", async ({
		expect,
		task,
	}) => {
		const projectDir = await createProject(task);
		await writeJson(projectDir, "config/base.json", {
			compilerOptions: {
				...ISOLATED_COMPILER_OPTIONS,
				outDir: "../dist",
				rootDir: "../src",
			},
			include: ["../src"],
		});
		await writeJson(projectDir, "nested/tsconfig.json", {
			extends: "../config/base.json",
		});
		const emittedFiles = await listEmittedFiles(projectDir, [], "nested");

		expect(emittedFiles.length).toBeGreaterThan(0);

		await writeFile(join(projectDir, "dist/stale.js"), "stale");

		const cleanup = await runTscAfter(["--project", "nested"], {
			cwd: projectDir,
		});

		expect(cleanup.exitCode).toBe(0);

		for (const fileName of emittedFiles) {
			await expect(pathExists(join(projectDir, fileName))).resolves.toBe(true);
		}

		await expect(pathExists(join(projectDir, "dist/stale.js"))).resolves.toBe(
			false,
		);
	});
});
