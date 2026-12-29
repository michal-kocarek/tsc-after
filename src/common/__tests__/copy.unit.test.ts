import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it, vi } from "vitest";

import { resolveCleanupRoots } from "../cleanup.ts";
import {
	applyCopy,
	type CopyEntry,
	isFileUpToDate,
	parseCopyEntry,
	planCopy as planCopyWithRoots,
} from "../copy.ts";
import { realpath } from "../paths.ts";

describe(isFileUpToDate, () => {
	it("matches equal sizes and modification times", ({ expect }) => {
		expect(
			isFileUpToDate({ mtimeMs: 1000, size: 12 }, { mtimeMs: 1000, size: 12 }),
		).toBe(true);
	});

	it("accepts a modification-time difference below 1 ms", ({ expect }) => {
		expect(
			isFileUpToDate(
				{ mtimeMs: 1000, size: 12 },
				{ mtimeMs: 1000.5, size: 12 },
			),
		).toBe(true);
		expect(
			isFileUpToDate(
				{ mtimeMs: 1000.5, size: 12 },
				{ mtimeMs: 1000, size: 12 },
			),
		).toBe(true);
	});

	it("rejects a modification-time difference of 1 ms", ({ expect }) => {
		expect(
			isFileUpToDate({ mtimeMs: 1000, size: 12 }, { mtimeMs: 1001, size: 12 }),
		).toBe(false);
		expect(
			isFileUpToDate({ mtimeMs: 1001, size: 12 }, { mtimeMs: 1000, size: 12 }),
		).toBe(false);
	});

	it("rejects different sizes", ({ expect }) => {
		expect(
			isFileUpToDate({ mtimeMs: 1000, size: 12 }, { mtimeMs: 1000, size: 13 }),
		).toBe(false);
	});
});

describe(parseCopyEntry, () => {
	it("splits at the last colon", ({ expect }) => {
		expect(parseCopyEntry("src:file.json:assets/file.json")).toStrictEqual({
			destination: "assets/file.json",
			source: "src:file.json",
		});
	});

	it("preserves a Windows drive letter", ({ expect }) => {
		expect(parseCopyEntry("C:\\schema.json:schemas/schema.json")).toStrictEqual(
			{
				destination: "schemas/schema.json",
				source: "C:\\schema.json",
			},
		);
	});

	it("returns undefined when the separator is missing", ({ expect }) => {
		expect(parseCopyEntry("src/file.json")).toBeUndefined();
	});

	it("returns undefined when the source is empty", ({ expect }) => {
		expect(parseCopyEntry(":file.json")).toBeUndefined();
	});

	it("returns undefined when the destination is empty", ({ expect }) => {
		expect(parseCopyEntry("src/file.json:")).toBeUndefined();
	});
});

describe(planCopyWithRoots, () => {
	it("refuses an absolute destination", ({ expect, onTestFinished }) => {
		const projectDir = createTempDir(onTestFinished);
		const sourcePath = createSource(projectDir);

		expect(() =>
			planCopy(
				[copyEntry("src/schema.json", path.join(projectDir, "schema.json"))],
				createProject(projectDir),
				projectDir,
			),
		).toThrow("destination must be relative to outDir");
		expect(fs.existsSync(sourcePath)).toBe(true);
	});

	it("refuses a destination containing a parent segment", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir);

		expect(() =>
			planCopy(
				[copyEntry("src/schema.json", "../schema.json")],
				createProject(projectDir),
				projectDir,
			),
		).toThrow("destination must not contain '..'");
	});

	it("refuses the outDir itself as a destination", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir);

		expect(() =>
			planCopy(
				[copyEntry("src/schema.json", ".")],
				createProject(projectDir),
				projectDir,
			),
		).toThrow("it resolves to outDir");
	});

	it("refuses a destination ending in a directory separator", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir);

		for (const destination of ["assets/", "assets\\"]) {
			expect(() =>
				planCopy(
					[copyEntry("src/schema.json", destination)],
					createProject(projectDir),
					projectDir,
				),
			).toThrow("destination must not end with a directory separator");
		}
	});

	it("refuses missing source files", ({ expect, onTestFinished }) => {
		const projectDir = createTempDir(onTestFinished);
		const missingSourcePath = path.join(projectDir, "missing.json");

		expect(() =>
			planCopy(
				[copyEntry(missingSourcePath, "schema.json")],
				createProject(projectDir),
				projectDir,
			),
		).toThrow("Refusing to copy 'missing.json': it does not exist.");
	});

	it.skipIf(process.platform === "win32")(
		"refuses Unix socket sources and nested entries",
		async ({ expect, onTestFinished }) => {
			const projectDir = createTempDir(onTestFinished);
			const specialEntries: { close: () => Promise<void> }[] = [];

			try {
				const sourceSpecial = await createUnixSocketEntry(
					projectDir,
					"src/socket",
				);
				specialEntries.push(sourceSpecial);
				const nestedSpecial = await createUnixSocketEntry(
					projectDir,
					"public/socket",
				);
				specialEntries.push(nestedSpecial);

				expect(() =>
					planCopy(
						[copyEntry("src/socket", "schema.json")],
						createProject(projectDir),
						projectDir,
					),
				).toThrow(
					`Refusing to copy '${path.join("src", "socket")}': it is not a regular file or directory.`,
				);
				expect(() =>
					planCopy(
						[copyEntry("public", "assets")],
						createProject(projectDir),
						projectDir,
					),
				).toThrow(
					`Refusing to copy 'public': it contains '${path.join("public", "socket")}', which is not a regular file or directory.`,
				);
			} finally {
				await Promise.all(specialEntries.map(({ close }) => close()));
			}
		},
	);

	it.skipIf(process.platform !== "win32")(
		"refuses simulated Windows special sources and nested entries",
		({ expect, onTestFinished }) => {
			const projectDir = createTempDir(onTestFinished);
			const sourceSpecialPath = createSource(projectDir, "src/socket");
			const nestedSpecialPath = createSource(projectDir, "public/socket");
			const specialPaths = new Set([nestedSpecialPath, sourceSpecialPath]);
			const originalLstatSync = fs.lstatSync;
			// Keep this shared fs mock synchronous; yielding could expose it to concurrent tests.
			using lstatSync = vi
				.spyOn(fs, "lstatSync")
				.mockImplementation((filePath) => {
					const stats = originalLstatSync(filePath);
					if (specialPaths.has(path.resolve(String(filePath)))) {
						Object.defineProperty(stats, "isFile", { value: () => false });
					}
					return stats;
				});

			expect(() =>
				planCopy(
					[copyEntry("src/socket", "schema.json")],
					createProject(projectDir),
					projectDir,
				),
			).toThrow(
				`Refusing to copy '${path.join("src", "socket")}': it is not a regular file or directory.`,
			);
			expect(() =>
				planCopy(
					[copyEntry("public", "assets")],
					createProject(projectDir),
					projectDir,
				),
			).toThrow(
				`Refusing to copy 'public': it contains '${path.join("public", "socket")}', which is not a regular file or directory.`,
			);
			expect(lstatSync).toHaveBeenCalledWith(sourceSpecialPath);
			expect(lstatSync).toHaveBeenCalledWith(nestedSpecialPath);
		},
	);

	it("refuses entries on another device", ({ expect, onTestFinished }) => {
		const projectDir = createTempDir(onTestFinished);
		const mountedDirPath = path.join(projectDir, "device/mounted");
		fs.mkdirSync(mountedDirPath, { recursive: true });
		const originalLstatSync = fs.lstatSync;
		// Keep this shared fs mock synchronous; yielding could expose it to concurrent tests.
		using lstatSync = vi
			.spyOn(fs, "lstatSync")
			.mockImplementation((filePath) => {
				const stats = originalLstatSync(filePath);
				if (path.resolve(String(filePath)) === mountedDirPath) {
					Object.defineProperty(stats, "dev", { value: stats.dev + 1 });
				}
				return stats;
			});

		expect(() =>
			planCopy(
				[copyEntry("device", "assets")],
				createProject(projectDir),
				projectDir,
			),
		).toThrow(
			`Refusing to copy 'device': it contains '${path.join("device", "mounted")}', which is on a different device.`,
		);
		expect(lstatSync).toHaveBeenCalledWith(mountedDirPath);
	});

	it("maps directory files below the destination and outDir itself", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const logoPath = createSource(projectDir, "public/icons/logo.svg", "logo");
		const readmePath = createSource(projectDir, "public/readme.txt", "readme");
		const project = createProject(projectDir);

		expect(
			planCopy([copyEntry("public", "static")], project, projectDir),
		).toStrictEqual([
			{
				destinationPath: path.join(projectDir, "dist/static/icons/logo.svg"),
				sourcePath: logoPath,
				type: "copyFile",
			},
			{
				destinationPath: path.join(projectDir, "dist/static/readme.txt"),
				sourcePath: readmePath,
				type: "copyFile",
			},
		]);

		expect(
			planCopy([copyEntry("public", ".")], project, projectDir),
		).toStrictEqual([
			{
				destinationPath: path.join(projectDir, "dist/icons/logo.svg"),
				sourcePath: logoPath,
				type: "copyFile",
			},
			{
				destinationPath: path.join(projectDir, "dist/readme.txt"),
				sourcePath: readmePath,
				type: "copyFile",
			},
		]);
	});

	it("plans no files for empty directories", ({ expect, onTestFinished }) => {
		const projectDir = createTempDir(onTestFinished);
		fs.mkdirSync(path.join(projectDir, "public/empty"), { recursive: true });

		const plan = planCopy(
			[copyEntry("public", "static")],
			createProject(projectDir),
			projectDir,
		);

		expect(plan).toStrictEqual([]);

		applyCopy(plan, { dry: false });

		expect(fs.existsSync(path.join(projectDir, "dist"))).toBe(false);
	});

	it("refuses a directory source that contains outDir even when it is missing", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);

		expect(() =>
			planCopy(
				[copyEntry(".", ".")],
				createProject(projectDir, { outDir: "generated" }),
				projectDir,
			),
		).toThrow("Refusing to copy '.': it contains outDir 'generated'.");
	});

	it("refuses a directory source that contains a missing declarationDir", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		fs.mkdirSync(path.join(projectDir, "public"));

		expect(() =>
			planCopy(
				[copyEntry("public", "assets")],
				createProject(projectDir, { declarationDir: "public/types" }),
				projectDir,
			),
		).toThrow(
			`Refusing to copy 'public': it contains declarationDir '${path.join("public", "types")}'.`,
		);
	});

	it("refuses a directory source whose real path contains declarationDir", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir, "actual/public/logo.svg");
		fs.symlinkSync(
			path.join(projectDir, "actual"),
			path.join(projectDir, "linked"),
			"dir",
		);

		expect(() =>
			planCopy(
				[copyEntry("linked/public", "assets")],
				createProject(projectDir, {
					declarationDir: "actual/public/types",
				}),
				projectDir,
			),
		).toThrow(
			`Refusing to copy '${path.join("linked", "public")}': it contains declarationDir '${path.join("actual", "public", "types")}'.`,
		);
	});

	it("allows a safe symbolic-link ancestor of a source directory", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const sourcePath = createSource(projectDir, "actual/public/logo.svg");
		fs.symlinkSync(
			path.join(projectDir, "actual"),
			path.join(projectDir, "linked"),
			"dir",
		);

		expect(
			planCopy(
				[copyEntry("linked/public", "assets")],
				createProject(projectDir),
				projectDir,
			),
		).toStrictEqual([
			{
				destinationPath: path.join(projectDir, "dist/assets/logo.svg"),
				sourcePath: path.join(projectDir, "linked/public/logo.svg"),
				type: "copyFile",
			},
		]);
		expect(fs.existsSync(sourcePath)).toBe(true);
	});

	it("refuses symbolic links inside a directory source", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const sourcePath = createSource(projectDir, "public/logo.svg");
		fs.symlinkSync(sourcePath, path.join(projectDir, "public/linked.svg"));

		expect(() =>
			planCopy(
				[copyEntry("public", "assets")],
				createProject(projectDir),
				projectDir,
			),
		).toThrow(
			`Refusing to copy 'public': it contains '${path.join("public", "linked.svg")}', which is a symbolic link.`,
		);
	});

	it("refuses symbolic-link sources", ({ expect, onTestFinished }) => {
		const projectDir = createTempDir(onTestFinished);
		const targetPath = createSource(projectDir);
		const linkPath = path.join(projectDir, "src/linked.json");
		fs.symlinkSync(targetPath, linkPath);

		expect(() =>
			planCopy(
				[copyEntry("src/linked.json", "schema.json")],
				createProject(projectDir),
				projectDir,
			),
		).toThrow(
			`Refusing to copy '${path.join("src", "linked.json")}': it is a symbolic link.`,
		);
	});

	it.skipIf(process.platform === "win32")(
		"refuses a source whose path contains a symbolic-link loop",
		({ expect, onTestFinished }) => {
			const projectDir = createTempDir(onTestFinished);
			fs.symlinkSync("loop", path.join(projectDir, "loop"), "dir");

			expect(() =>
				planCopy(
					[copyEntry("loop/file", "assets/file")],
					createProject(projectDir),
					projectDir,
				),
			).toThrow(
				"Refusing to copy 'loop/file': its path contains a symbolic-link loop.",
			);
		},
	);

	it("refuses sources outside the current working directory", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const outsideDir = createTempDir(onTestFinished);
		const outsidePath = path.join(outsideDir, "outside.json");
		fs.writeFileSync(outsidePath, "outside");

		expect(() =>
			planCopy(
				[copyEntry(outsidePath, "schema.json")],
				createProject(projectDir),
				projectDir,
			),
		).toThrow("it is outside the current working directory");
	});

	it("refuses a source whose real path is outside the current working directory", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const outsideDir = createTempDir(onTestFinished);
		const outsidePath = path.join(outsideDir, "outside.json");
		const linkPath = path.join(projectDir, "linked");
		fs.writeFileSync(outsidePath, "outside");
		fs.symlinkSync(outsideDir, linkPath, "dir");

		expect(() =>
			planCopy(
				[copyEntry("linked/outside.json", "schema.json")],
				createProject(projectDir),
				projectDir,
			),
		).toThrow("its real path is outside the current working directory");
	});

	it("refuses a source inside outDir", ({ expect, onTestFinished }) => {
		const projectDir = createTempDir(onTestFinished);
		const sourcePath = createSource(projectDir, "dist/schema.json");

		expect(() =>
			planCopy(
				[copyEntry("dist/schema.json", "schema.json")],
				createProject(projectDir),
				projectDir,
			),
		).toThrow(
			`Refusing to copy '${path.join("dist", "schema.json")}': it is inside outDir 'dist'.`,
		);
		expect(fs.existsSync(sourcePath)).toBe(true);
	});

	it("refuses a directory source inside outDir", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir, "dist/public/logo.svg");

		expect(() =>
			planCopy(
				[copyEntry("dist/public", "assets")],
				createProject(projectDir),
				projectDir,
			),
		).toThrow("it is inside outDir 'dist'");
	});

	it("refuses a source inside declarationDir", ({ expect, onTestFinished }) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir, "types/schema.d.ts");

		expect(() =>
			planCopy(
				[copyEntry("types/schema.d.ts", "schema.d.ts")],
				createProject(projectDir, { declarationDir: "types" }),
				projectDir,
			),
		).toThrow(
			`Refusing to copy '${path.join("types", "schema.d.ts")}': it is inside declarationDir 'types'.`,
		);
	});

	it("refuses destinations shared by copy entries", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir);

		expect(() =>
			planCopy(
				[
					copyEntry("src/schema.json", "schema.json"),
					copyEntry("src/schema.json", "schema.json"),
				],
				createProject(projectDir),
				projectDir,
			),
		).toThrow("is shared with another copy destination");
	});

	it("allows case-only destination differences on case-sensitive paths", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir);
		const entries = [
			copyEntry("src/schema.json", "schema.json"),
			copyEntry("src/schema.json", "SCHEMA.json"),
		];

		expect(
			planCopy(
				entries,
				createProject(projectDir, { useCaseSensitiveFileNames: true }),
				projectDir,
			),
		).toHaveLength(2);
	});

	it("refuses case-only destination differences on case-insensitive paths", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir);

		expect(() =>
			planCopy(
				[
					copyEntry("src/schema.json", "schema.json"),
					copyEntry("src/schema.json", "SCHEMA.json"),
				],
				createProject(projectDir, { useCaseSensitiveFileNames: false }),
				projectDir,
			),
		).toThrow("is shared with another copy destination");
	});

	it("allows directory copies to share a destination directory", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir, "first/one.json");
		createSource(projectDir, "second/two.json");

		expect(
			planCopy(
				[copyEntry("first", "assets"), copyEntry("second", "assets")],
				createProject(projectDir),
				projectDir,
			),
		).toHaveLength(2);
	});

	it("refuses case-only file conflicts when paths are case-insensitive", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir, "first/Logo.json");
		createSource(projectDir, "second/logo.json");

		expect(() =>
			planCopy(
				[
					copyEntry("first/Logo.json", "assets/Logo.json"),
					copyEntry("second/logo.json", "assets/logo.json"),
				],
				createProject(projectDir, { useCaseSensitiveFileNames: false }),
				projectDir,
			),
		).toThrow("is shared with another copy destination");
	});

	it("refuses destinations nested under another destination", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir);

		expect(() =>
			planCopy(
				[
					copyEntry("src/schema.json", "assets"),
					copyEntry("src/schema.json", "assets/schema.json"),
				],
				createProject(projectDir),
				projectDir,
			),
		).toThrow("is nested with another copy destination");
	});

	it("refuses a file destination that is an ancestor of a directory copy", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir, "src/schema.json");
		createSource(projectDir, "public/logo.svg");

		expect(() =>
			planCopy(
				[copyEntry("src/schema.json", "assets"), copyEntry("public", "assets")],
				createProject(projectDir),
				projectDir,
			),
		).toThrow("is nested with another copy destination");
	});

	it("refuses destinations that overlap project outputs", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir);
		const outputPath = path.join(projectDir, "dist/schema.json");

		expect(() =>
			planCopy(
				[copyEntry("src/schema.json", "schema.json")],
				createProject(projectDir, { outputPaths: [outputPath] }),
				projectDir,
			),
		).toThrow("it is an output of the project");
	});

	it("refuses a directory copy that overlaps a project output", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir, "public/schema.json");

		expect(() =>
			planCopy(
				[copyEntry("public", "assets")],
				createProject(projectDir, {
					outputPaths: [path.join(projectDir, "dist/assets/schema.json")],
				}),
				projectDir,
			),
		).toThrow("it is an output of the project");
	});

	it("refuses destinations whose parent path passes through an output", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir);

		expect(() =>
			planCopy(
				[copyEntry("src/schema.json", "assets/schema.json")],
				createProject(projectDir, {
					outputPaths: [path.join(projectDir, "dist/assets")],
				}),
				projectDir,
			),
		).toThrow("overlaps an output of the project");
	});

	it("refuses existing destination directories", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir);
		fs.mkdirSync(path.join(projectDir, "dist/assets"), { recursive: true });

		expect(() =>
			planCopy(
				[copyEntry("src/schema.json", "assets")],
				createProject(projectDir),
				projectDir,
			),
		).toThrow("it is not a regular file");
	});

	it("refuses an existing symbolic-link destination", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const sourcePath = createSource(projectDir);
		const linkedPath = path.join(projectDir, "dist/linked.json");
		fs.mkdirSync(path.dirname(linkedPath), { recursive: true });
		fs.symlinkSync(sourcePath, linkedPath);

		expect(() =>
			planCopy(
				[copyEntry("src/schema.json", "linked.json")],
				createProject(projectDir),
				projectDir,
			),
		).toThrow("it is a symbolic link");
	});

	it("refuses symbolic-link path components below outDir", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const sourcePath = createSource(projectDir);
		const targetDir = createTempDir(onTestFinished);
		const linkedDir = path.join(projectDir, "dist/assets");
		fs.mkdirSync(path.dirname(linkedDir), { recursive: true });
		fs.symlinkSync(targetDir, linkedDir, "dir");

		expect(() =>
			planCopy(
				[copyEntry("src/schema.json", "assets/schema.json")],
				createProject(projectDir),
				projectDir,
			),
		).toThrow(
			`path component '${path.join("dist", "assets")}' is a symbolic link`,
		);
		expect(fs.existsSync(sourcePath)).toBe(true);
	});

	it("refuses non-directory path components below outDir", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir);
		const componentPath = path.join(projectDir, "dist/assets");
		fs.mkdirSync(path.dirname(componentPath), { recursive: true });
		fs.writeFileSync(componentPath, "not a directory");

		expect(() =>
			planCopy(
				[copyEntry("src/schema.json", "assets/schema.json")],
				createProject(projectDir),
				projectDir,
			),
		).toThrow(
			`path component '${path.join("dist", "assets")}' is not a directory`,
		);
	});

	it("skips a destination with matching size and modification time", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const sourcePath = createSource(projectDir, "src/schema.json", "schema");
		const destinationPath = path.join(projectDir, "dist/schema.json");
		fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
		fs.writeFileSync(destinationPath, "schema");
		const sourceStat = fs.statSync(sourcePath);
		fs.utimesSync(
			destinationPath,
			sourceStat.atimeMs / 1000,
			sourceStat.mtimeMs / 1000,
		);

		expect(
			planCopy(
				[copyEntry("src/schema.json", "schema.json")],
				createProject(projectDir),
				projectDir,
			),
		).toStrictEqual([
			{
				destinationPath,
				reason: "up to date",
				sourcePath,
				type: "skipped",
			},
		]);
	});

	it("skips when contents differ but size and modification time match", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const sourcePath = createSource(projectDir, "src/schema.json", "schema");
		const destinationPath = path.join(projectDir, "dist/schema.json");
		fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
		fs.writeFileSync(destinationPath, "scheme");
		const sourceStat = fs.statSync(sourcePath);
		fs.utimesSync(
			destinationPath,
			sourceStat.atimeMs / 1000,
			sourceStat.mtimeMs / 1000,
		);

		expect(
			planCopy(
				[copyEntry("src/schema.json", "schema.json")],
				createProject(projectDir),
				projectDir,
			),
		).toStrictEqual([
			{
				destinationPath,
				reason: "up to date",
				sourcePath,
				type: "skipped",
			},
		]);
	});

	it("plans a copy when only the modification time differs", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const sourcePath = createSource(projectDir, "src/schema.json", "schema");
		const destinationPath = path.join(projectDir, "dist/schema.json");
		fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
		fs.writeFileSync(destinationPath, "schema");
		fs.utimesSync(destinationPath, 0, 0);

		expect(
			planCopy(
				[copyEntry("src/schema.json", "schema.json")],
				createProject(projectDir),
				projectDir,
			),
		).toStrictEqual([{ destinationPath, sourcePath, type: "copyFile" }]);
	});

	it("plans a copy when sizes differ", ({ expect, onTestFinished }) => {
		const projectDir = createTempDir(onTestFinished);
		const sourcePath = createSource(projectDir);
		const destinationPath = path.join(projectDir, "dist/schema.json");
		fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
		fs.writeFileSync(destinationPath, "old schema");

		expect(
			planCopy(
				[copyEntry("src/schema.json", "schema.json")],
				createProject(projectDir),
				projectDir,
			),
		).toStrictEqual([{ destinationPath, sourcePath, type: "copyFile" }]);
	});
});

describe(applyCopy, () => {
	it("creates parent directories and copies planned files", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const sourcePath = createSource(projectDir);
		const destinationPath = path.join(projectDir, "dist/assets/schema.json");
		const plan = planCopy(
			[copyEntry("src/schema.json", "assets/schema.json")],
			createProject(projectDir),
			projectDir,
		);

		applyCopy(plan, { dry: false });

		expect(fs.readFileSync(destinationPath, "utf8")).toBe(
			fs.readFileSync(sourcePath, "utf8"),
		);

		const destinationStat = fs.statSync(destinationPath);
		const sourceStat = fs.statSync(sourcePath);

		expect(Math.abs(destinationStat.mtimeMs - sourceStat.mtimeMs)).toBeLessThan(
			1,
		);
	});

	it("overwrites an existing regular file", ({ expect, onTestFinished }) => {
		const projectDir = createTempDir(onTestFinished);
		const sourcePath = createSource(projectDir);
		const destinationPath = path.join(projectDir, "dist/schema.json");
		fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
		fs.writeFileSync(destinationPath, "old schema");
		const plan = planCopy(
			[copyEntry("src/schema.json", "schema.json")],
			createProject(projectDir),
			projectDir,
		);

		applyCopy(plan, { dry: false });

		expect(fs.readFileSync(destinationPath, "utf8")).toBe(
			fs.readFileSync(sourcePath, "utf8"),
		);
	});

	it("writes nothing in a dry run", ({ expect, onTestFinished }) => {
		const projectDir = createTempDir(onTestFinished);
		createSource(projectDir);
		const plan = planCopy(
			[copyEntry("src/schema.json", "assets/schema.json")],
			createProject(projectDir),
			projectDir,
		);

		applyCopy(plan, { dry: true });

		expect(fs.existsSync(path.join(projectDir, "dist/assets"))).toBe(false);
	});
});

function copyEntry(source: string, destination: string): CopyEntry {
	return { destination, source };
}

function createProject(
	projectDir: string,
	{
		declarationDir,
		outDir = "dist",
		outputPaths = [],
		useCaseSensitiveFileNames = true,
	}: {
		declarationDir?: string;
		outDir?: string;
		outputPaths?: string[];
		useCaseSensitiveFileNames?: boolean;
	} = {},
): Parameters<typeof planCopyWithRoots>[1] &
	Parameters<typeof resolveCleanupRoots>[0] {
	return {
		declarationDir:
			declarationDir === undefined
				? undefined
				: path.resolve(projectDir, declarationDir),
		outDir: path.resolve(projectDir, outDir),
		outputPaths: new Set(outputPaths),
		sourceFileNames: [],
		useCaseSensitiveFileNames,
	};
}

function createSource(
	projectDir: string,
	relativePath = "src/schema.json",
	content = "schema",
): string {
	const sourcePath = path.join(projectDir, relativePath);
	fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
	fs.writeFileSync(sourcePath, content);
	return sourcePath;
}

function createTempDir(onTestFinished: (cleanup: () => void) => void): string {
	const projectDir = realpath(
		fs.mkdtempSync(path.join(os.tmpdir(), "tsc-after-copy-")),
	);
	onTestFinished(() => {
		fs.rmSync(projectDir, { force: true, recursive: true });
	});
	return projectDir;
}

async function createUnixSocketEntry(
	projectDir: string,
	relativePath: string,
): Promise<{ close: () => Promise<void> }> {
	const entryPath = path.join(projectDir, relativePath);
	fs.mkdirSync(path.dirname(entryPath), { recursive: true });
	const server = net.createServer();
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(entryPath, resolve);
	});
	return {
		close: () =>
			new Promise<void>((resolve, reject) => {
				server.close((error) => {
					if (error !== undefined) {
						reject(error);
						return;
					}
					resolve();
				});
			}),
	};
}

function planCopy(
	entries: readonly CopyEntry[],
	project: Parameters<typeof planCopyWithRoots>[1] &
		Parameters<typeof resolveCleanupRoots>[0],
	cwd: string,
) {
	const roots = resolveCleanupRoots(project, cwd);
	return planCopyWithRoots(entries, project, roots, cwd);
}
