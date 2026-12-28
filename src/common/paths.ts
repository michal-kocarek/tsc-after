import fs from "node:fs";
import path from "node:path";

import { isNodeErrorOf } from "./errors.ts";

export type DirEntryKind =
	"differentDevice" | "directory" | "file" | "symbolicLink" | "unknown";

export interface UnsafeDirectoryComponent {
	path: string;
	reason: "notDirectory" | "symbolicLink";
}

export function classifyDirEntry(
	stat: Pick<fs.Stats, "dev" | "isDirectory" | "isFile" | "isSymbolicLink">,
	parentStat: Pick<fs.Stats, "dev">,
): DirEntryKind {
	if (stat.dev !== parentStat.dev) {
		return "differentDevice";
	}
	if (stat.isSymbolicLink()) {
		return "symbolicLink";
	}
	if (stat.isFile()) {
		return "file";
	}
	if (stat.isDirectory()) {
		return "directory";
	}
	return "unknown";
}

/**
 * Formats a path relative to cwd where possible, using platform path separators
 * and `.` for cwd itself, and escapes control characters for terminal and log output.
 */
export function displayPath(cwd: string, filePath: string): string {
	return escapeControlCharacters(path.relative(cwd, filePath) || ".");
}

/** Escapes Unicode control and line/paragraph separators to keep output on one line and prevent terminal control sequences. */
export function escapeControlCharacters(value: string): string {
	// Match Unicode control characters (Cc), line separators (Zl), and paragraph separators (Zp).
	return value.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, (character) => {
		if (character === "\n") {
			return "\\n";
		}
		if (character === "\r") {
			return "\\r";
		}
		if (character === "\t") {
			return "\\t";
		}
		return `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`;
	});
}

/**
 * Checks existing directory components after startDirPath through endDirPath,
 * stopping at the first missing component. The caller must ensure endDirPath
 * is inside or equal to startDirPath.
 */
export function findUnsafeDirectoryComponent(
	startDirPath: string,
	endDirPath: string,
): undefined | UnsafeDirectoryComponent {
	let componentPath = startDirPath;
	for (const component of path
		.relative(startDirPath, endDirPath)
		.split(path.sep)
		.filter(Boolean)) {
		componentPath = path.join(componentPath, component);
		const stat = lstatIfExists(componentPath);
		if (stat === undefined) {
			break;
		}
		if (stat.isSymbolicLink()) {
			return { path: componentPath, reason: "symbolicLink" };
		}
		if (!stat.isDirectory()) {
			return { path: componentPath, reason: "notDirectory" };
		}
	}

	return undefined;
}

export function isPathInside(
	dirPath: string,
	filePath: string,
	useCaseSensitiveFileNames: boolean,
): boolean {
	const normalizedDirPath = normalizePathForComparison(
		dirPath,
		useCaseSensitiveFileNames,
	);
	const normalizedFilePath = normalizePathForComparison(
		filePath,
		useCaseSensitiveFileNames,
	);

	return (
		normalizedDirPath === normalizedFilePath ||
		normalizedFilePath.startsWith(
			ensureTrailingDirectorySeparator(normalizedDirPath),
		)
	);
}

export function lstatIfExists(filePath: string): fs.Stats | undefined {
	try {
		return fs.lstatSync(filePath);
	} catch (error) {
		if (
			isNodeErrorOf(error, Error, "ENOENT") ||
			isNodeErrorOf(error, Error, "ENOTDIR")
		) {
			return undefined;
		}
		throw error;
	}
}

export function normalizedAncestorDirPaths(
	filePath: string,
	rootPath: string,
	useCaseSensitiveFileNames: boolean,
): string[] {
	const normalizedRootPath = normalizePathForComparison(
		rootPath,
		useCaseSensitiveFileNames,
	);
	const rootPathPrefix = ensureTrailingDirectorySeparator(normalizedRootPath);
	const ancestorDirPaths: string[] = [];
	let dirPath: string | undefined = path.dirname(filePath);

	while (dirPath !== undefined) {
		const normalizedDirPath = normalizePathForComparison(
			dirPath,
			useCaseSensitiveFileNames,
		);
		if (
			normalizedDirPath !== normalizedRootPath &&
			!normalizedDirPath.startsWith(rootPathPrefix)
		) {
			break;
		}

		ancestorDirPaths.push(normalizedDirPath);
		if (normalizedDirPath === normalizedRootPath) {
			break;
		}

		const parentDirPath = path.dirname(dirPath);
		dirPath = parentDirPath === dirPath ? undefined : parentDirPath;
	}

	return ancestorDirPaths;
}

export function normalizePathForComparison(
	filePath: string,
	useCaseSensitiveFileNames: boolean,
): string {
	const normalizedPath = path.resolve(filePath);
	return useCaseSensitiveFileNames
		? normalizedPath
		: normalizedPath.toLowerCase();
}

function ensureTrailingDirectorySeparator(filePath: string): string {
	return filePath.endsWith(path.sep) ? filePath : `${filePath}${path.sep}`;
}

/**
 * Uses the native realpath implementation to match TypeScript's canonical
 * paths, including Windows 8.3 names and junctions.
 */
export function realpath(filePath: string): string {
	return fs.realpathSync.native(filePath);
}
