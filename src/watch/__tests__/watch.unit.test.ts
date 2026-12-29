import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, vi } from "vitest";

import type { WatchInputs } from "../watch.ts";

import { UserError } from "../../common/errors.ts";
import { realpath } from "../../common/paths.ts";
import { loadChokidar, resolveWatchTargets } from "../watch.ts";

describe(loadChokidar, () => {
	it("loads Chokidar on demand", async ({ expect }) => {
		const chokidar = await loadChokidar();

		expect(chokidar.watch).toBeTypeOf("function");
	});
});

describe(resolveWatchTargets, () => {
	it("watches cleanup roots recursively", ({ expect, onTestFinished }) => {
		const dir = createTempDir(onTestFinished);
		const outDir = path.join(dir, "dist");
		fs.mkdirSync(outDir);

		expect(
			resolveWatchTargets(createInputs(dir, { cleanupRootPaths: [outDir] })),
		).toStrictEqual([{ path: outDir, recursive: true }]);
	});

	it("watches a directory copy source recursively and a file copy source through its parent", ({
		expect,
		onTestFinished,
	}) => {
		const dir = createTempDir(onTestFinished);
		const assetsDir = path.join(dir, "assets");
		const dataDir = path.join(dir, "data");
		fs.mkdirSync(assetsDir);
		fs.mkdirSync(dataDir);
		const dataFile = path.join(dataDir, "a.json");
		fs.writeFileSync(dataFile, "{}");

		expect(
			resolveWatchTargets(
				createInputs(dir, { copySourcePaths: [dataFile, assetsDir] }),
			),
		).toStrictEqual([
			{ path: assetsDir, recursive: true },
			{ path: dataDir, recursive: false },
		]);
	});

	it("watches the directories of source files and config files without recursion", ({
		expect,
		onTestFinished,
	}) => {
		const dir = createTempDir(onTestFinished);
		const srcDir = path.join(dir, "src");
		fs.mkdirSync(srcDir);

		expect(
			resolveWatchTargets(
				createInputs(dir, {
					configFilePaths: [path.join(dir, "tsconfig.json")],
					sourceFileNames: [
						path.join(srcDir, "a.ts"),
						path.join(srcDir, "b.ts"),
					],
				}),
			),
		).toStrictEqual([
			{ path: dir, recursive: false },
			{ path: srcDir, recursive: false },
		]);
	});

	it("watches the nearest existing ancestor of a missing path non-recursively", ({
		expect,
		onTestFinished,
	}) => {
		const dir = createTempDir(onTestFinished);

		expect(
			resolveWatchTargets(
				createInputs(dir, {
					cleanupRootPaths: [path.join(dir, "dist", "nested")],
				}),
			),
		).toStrictEqual([{ path: dir, recursive: false }]);
	});

	it.skipIf(process.platform === "win32")(
		"watches an accessible ancestor when a copy source path contains a symbolic-link loop",
		({ expect, onTestFinished }) => {
			const dir = createTempDir(onTestFinished);
			fs.symlinkSync("loop", path.join(dir, "loop"), "dir");

			expect(
				resolveWatchTargets(
					createInputs(dir, {
						copySourcePaths: [path.join(dir, "loop", "file")],
					}),
				),
			).toStrictEqual([{ path: dir, recursive: false }]);
		},
	);

	it.skipIf(process.platform === "win32")(
		"watches an accessible ancestor when a config path contains a symbolic-link loop",
		({ expect, onTestFinished }) => {
			const dir = createTempDir(onTestFinished);
			const loopPath = path.join(dir, "loop");
			fs.symlinkSync("loop", loopPath, "dir");

			expect(
				resolveWatchTargets(
					createInputs(dir, {
						configFilePaths: [path.join(loopPath, "tsconfig.json")],
					}),
				),
			).toStrictEqual([{ path: dir, recursive: false }]);
		},
	);

	it("propagates filesystem errors other than ELOOP", ({
		expect,
		onTestFinished,
	}) => {
		const dir = createTempDir(onTestFinished);
		const sourcePath = path.join(dir, "source.json");
		const originalLstatSync = fs.lstatSync;
		// Keep the shared filesystem spy synchronous to avoid exposing it to concurrent tests.
		using lstatSync = vi
			.spyOn(fs, "lstatSync")
			.mockImplementation((filePath) => {
				if (path.resolve(String(filePath)) === sourcePath) {
					throw Object.assign(new Error("Permission denied"), {
						code: "EACCES",
					});
				}
				return originalLstatSync(filePath);
			});

		expect(() =>
			resolveWatchTargets(createInputs(dir, { copySourcePaths: [sourcePath] })),
		).toThrow("Permission denied");
		expect(lstatSync).toHaveBeenCalledWith(sourcePath);
	});

	it.skipIf(process.platform === "win32")(
		"also watches the directory of a symbolically linked config's real path",
		({ expect, onTestFinished }) => {
			const dir = createTempDir(onTestFinished);
			const realDir = path.join(dir, "real");
			const linkDir = path.join(dir, "project");
			fs.mkdirSync(realDir);
			fs.mkdirSync(linkDir);
			fs.writeFileSync(path.join(realDir, "tsconfig.json"), "{}");
			fs.symlinkSync(
				path.join(realDir, "tsconfig.json"),
				path.join(linkDir, "tsconfig.json"),
			);

			expect(
				resolveWatchTargets(
					createInputs(dir, {
						configFilePaths: [path.join(linkDir, "tsconfig.json")],
					}),
				),
			).toStrictEqual([
				{ path: linkDir, recursive: false },
				{ path: realDir, recursive: false },
			]);
		},
	);

	it("dedupes targets, lets recursive win and lets a recursive target cover nested ones", ({
		expect,
		onTestFinished,
	}) => {
		const dir = createTempDir(onTestFinished);
		const outDir = path.join(dir, "dist");
		const nestedDir = path.join(outDir, "nested");
		fs.mkdirSync(nestedDir, { recursive: true });

		expect(
			resolveWatchTargets(
				createInputs(dir, {
					cleanupRootPaths: [outDir, outDir],
					configFilePaths: [path.join(dir, "tsconfig.json")],
					copySourcePaths: [path.join(outDir, "a.json")],
					sourceFileNames: [path.join(nestedDir, "a.ts")],
				}),
			),
		).toStrictEqual([
			{ path: dir, recursive: false },
			{ path: outDir, recursive: true },
		]);
	});

	it("compares paths case-insensitively when file names are case-insensitive", ({
		expect,
		onTestFinished,
	}) => {
		const dir = createTempDir(onTestFinished);
		const lowerDir = path.join(dir, "dist");
		fs.mkdirSync(lowerDir, { recursive: true });
		fs.mkdirSync(path.join(dir, "DIST"), { recursive: true });

		expect(
			resolveWatchTargets(
				createInputs(dir, {
					sourceFileNames: [
						path.join(lowerDir, "a.ts"),
						path.join(dir, "DIST", "b.ts"),
					],
					useCaseSensitiveFileNames: false,
				}),
			),
		).toStrictEqual([{ path: lowerDir, recursive: false }]);
	});

	it("refuses a recursive target at or above the home directory", ({
		expect,
		onTestFinished,
	}) => {
		const homeDir = createTempDir(onTestFinished);
		const projectDir = path.join(homeDir, "project");
		fs.mkdirSync(projectDir);

		expect(() =>
			resolveWatchTargets(
				createInputs(homeDir, { cleanupRootPaths: [homeDir] }),
			),
		).toThrow(UserError);
		expect(() =>
			resolveWatchTargets(
				createInputs(projectDir, { cleanupRootPaths: [homeDir] }),
			),
		).toThrow(
			`Refusing to watch '${homeDir}' recursively: it is at or above the home directory.`,
		);
		expect(() =>
			resolveWatchTargets(
				createInputs(projectDir, { copySourcePaths: [path.dirname(homeDir)] }),
			),
		).toThrow(UserError);
	});

	it("refuses a recursive target at the filesystem root", ({ expect }) => {
		const rootPath = path.parse(process.cwd()).root;

		expect(() =>
			resolveWatchTargets(
				createInputs(path.join(rootPath, "nowhere", "home"), {
					cleanupRootPaths: [rootPath],
				}),
			),
		).toThrow(
			`Refusing to watch '${rootPath}' recursively: it is the filesystem root.`,
		);
	});

	it("allows a recursive target below the home directory", ({
		expect,
		onTestFinished,
	}) => {
		const homeDir = createTempDir(onTestFinished);
		const outDir = path.join(homeDir, "dist");
		fs.mkdirSync(outDir);

		expect(
			resolveWatchTargets(
				createInputs(homeDir, { cleanupRootPaths: [outDir] }),
			),
		).toStrictEqual([{ path: outDir, recursive: true }]);
	});

	it("does not refuse a non-recursive watch of the home directory", ({
		expect,
		onTestFinished,
	}) => {
		const homeDir = createTempDir(onTestFinished);

		expect(
			resolveWatchTargets(
				createInputs(homeDir, {
					configFilePaths: [path.join(homeDir, "tsconfig.json")],
				}),
			),
		).toStrictEqual([{ path: homeDir, recursive: false }]);
	});
});

function createInputs(
	homeDirPath: string,
	overrides: Partial<WatchInputs>,
): WatchInputs {
	return {
		cleanupRootPaths: [],
		configFilePaths: [],
		copySourcePaths: [],
		homeDirPath,
		sourceFileNames: [],
		useCaseSensitiveFileNames: true,
		...overrides,
	};
}

function createTempDir(onTestFinished: (cleanup: () => void) => void): string {
	const dir = realpath(fs.mkdtempSync(path.join(os.tmpdir(), "tsc-after-")));
	onTestFinished(() => {
		fs.rmSync(dir, { force: true, recursive: true });
	});
	return dir;
}
