import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "vitest";

import {
	classifyDirEntry,
	displayPath,
	findUnsafeDirectoryComponent,
	isPathInside,
	normalizedAncestorDirPaths,
} from "../paths.ts";

describe(classifyDirEntry, () => {
	it("classifies entries by device and type", ({ expect }) => {
		const parentStat = { dev: 1 };
		const stat = {
			dev: 1,
			isDirectory: () => false,
			isFile: () => false,
			isSymbolicLink: () => false,
		};

		expect(
			classifyDirEntry({ ...stat, dev: 2, isFile: () => true }, parentStat),
		).toBe("differentDevice");
		expect(
			classifyDirEntry({ ...stat, isSymbolicLink: () => true }, parentStat),
		).toBe("symbolicLink");
		expect(classifyDirEntry({ ...stat, isFile: () => true }, parentStat)).toBe(
			"file",
		);
		expect(
			classifyDirEntry({ ...stat, isDirectory: () => true }, parentStat),
		).toBe("directory");
		expect(classifyDirEntry(stat, parentStat)).toBe("unknown");
	});
});

describe(findUnsafeDirectoryComponent, () => {
	it("ignores the starting directory and stops at a missing component", ({
		expect,
		onTestFinished,
	}) => {
		const tempDir = createTempDir(onTestFinished);
		const startDirPath = path.join(tempDir, "start");
		fs.writeFileSync(startDirPath, "not a directory");

		expect(
			findUnsafeDirectoryComponent(startDirPath, startDirPath),
		).toBeUndefined();

		const existingStartDirPath = path.join(tempDir, "existing");
		fs.mkdirSync(existingStartDirPath);
		const existingEndDirPath = path.join(existingStartDirPath, "nested");
		fs.mkdirSync(existingEndDirPath);

		expect(
			findUnsafeDirectoryComponent(existingStartDirPath, existingEndDirPath),
		).toBeUndefined();
		expect(
			findUnsafeDirectoryComponent(
				existingStartDirPath,
				path.join(existingStartDirPath, "missing", "nested"),
			),
		).toBeUndefined();
	});

	it("returns the first non-directory component including the end", ({
		expect,
		onTestFinished,
	}) => {
		const tempDir = createTempDir(onTestFinished);
		const startDirPath = path.join(tempDir, "start");
		const filePath = path.join(startDirPath, "file");
		fs.mkdirSync(startDirPath);
		fs.writeFileSync(filePath, "not a directory");

		expect(findUnsafeDirectoryComponent(startDirPath, filePath)).toStrictEqual({
			path: filePath,
			reason: "notDirectory",
		});
		expect(
			findUnsafeDirectoryComponent(startDirPath, path.join(filePath, "nested")),
		).toStrictEqual({ path: filePath, reason: "notDirectory" });
	});

	it.skipIf(process.platform === "win32")(
		"returns the first symbolic-link component",
		({ expect, onTestFinished }) => {
			const tempDir = createTempDir(onTestFinished);
			const startDirPath = path.join(tempDir, "start");
			const linkPath = path.join(startDirPath, "linked");
			const targetDirPath = path.join(tempDir, "target");
			fs.mkdirSync(startDirPath);
			fs.mkdirSync(targetDirPath);
			fs.symlinkSync(targetDirPath, linkPath, "dir");

			expect(
				findUnsafeDirectoryComponent(
					startDirPath,
					path.join(linkPath, "nested"),
				),
			).toStrictEqual({ path: linkPath, reason: "symbolicLink" });
		},
	);
});

describe(displayPath, () => {
	it("returns a dot for the current working directory", ({ expect }) => {
		const cwd = path.resolve("project");

		expect(displayPath(cwd, cwd)).toBe(".");
	});

	it("preserves ordinary Unicode paths and platform separators", ({
		expect,
	}) => {
		const cwd = path.resolve("project");

		expect(displayPath(cwd, path.join(cwd, "café", "dist"))).toBe(
			path.join("café", "dist"),
		);
	});

	it("escapes control characters", ({ expect }) => {
		const cwd = path.resolve("project");
		const filePath = path.join(cwd, "café\n\r\t\u0000\u0085\u2028\u2029");

		expect(displayPath(cwd, filePath)).toBe(
			"café\\n\\r\\t\\u0000\\u0085\\u2028\\u2029",
		);
	});
});

describe(isPathInside, () => {
	it("returns true for equal paths", ({ expect }) => {
		const dirPath = "project/dist";

		expect(isPathInside(dirPath, dirPath, true)).toBe(true);
	});

	it("returns true for a child path", ({ expect }) => {
		const dirPath = "project/dist";

		expect(isPathInside(dirPath, `${dirPath}/index.js`, true)).toBe(true);
	});

	it("returns false for a sibling with a shared prefix", ({ expect }) => {
		expect(isPathInside("project/dist", "project/dist2/index.js", true)).toBe(
			false,
		);
	});

	it("returns false for a parent path", ({ expect }) => {
		expect(isPathInside("project/dist", "project", true)).toBe(false);
	});

	it("supports relative paths", ({ expect }) => {
		expect(isPathInside("project/dist", "project/dist/index.js", true)).toBe(
			true,
		);
	});

	it("uses case-sensitive paths when requested", ({ expect }) => {
		expect(isPathInside("Project/dist", "project/dist/index.js", true)).toBe(
			false,
		);
	});

	it("uses case-insensitive paths when requested", ({ expect }) => {
		expect(isPathInside("Project/dist", "project/dist/index.js", false)).toBe(
			true,
		);
	});

	it("normalizes paths before checking containment", ({ expect }) => {
		expect(
			isPathInside("project/dist/.", "project/dist/nested/../index.js", true),
		).toBe(true);
	});
});

describe(normalizedAncestorDirPaths, () => {
	it("returns parent directories up to and including the root", ({
		expect,
	}) => {
		const rootPath = path.resolve("project/dist");
		const filePath = path.join(rootPath, "assets/schema.json");

		expect(normalizedAncestorDirPaths(filePath, rootPath, true)).toStrictEqual([
			path.join(rootPath, "assets"),
			rootPath,
		]);
	});

	it("stops at the filesystem root", ({ expect }) => {
		const rootPath = path.parse(process.cwd()).root;
		const filePath = path.join(rootPath, "project/assets/schema.json");

		expect(normalizedAncestorDirPaths(filePath, rootPath, true)).toStrictEqual([
			path.join(rootPath, "project", "assets"),
			path.join(rootPath, "project"),
			rootPath,
		]);
	});
});

function createTempDir(onTestFinished: (cleanup: () => void) => void): string {
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tsc-after-paths-"));
	onTestFinished(() => {
		fs.rmSync(tempDir, { force: true, recursive: true });
	});
	return tempDir;
}
