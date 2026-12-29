import fs from "node:fs";
import path from "node:path";

import { isNodeErrorOf } from "./errors.ts";

export type DirEntryKind =
	"differentDevice" | "directory" | "file" | "symbolicLink" | "unknown";

export interface PathMatcher {
	add: (filePath: string) => void;
	has: (filePath: string) => boolean;
}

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

/** Matches existing paths using filesystem identity for Unicode spelling variants. */
export function createExistingPathMatcher(
	paths: readonly string[],
	useCaseSensitiveFileNames: boolean,
): (filePath: string) => boolean {
	return createPathMatcher(paths, {
		conservative: false,
		useCaseSensitiveFileNames,
	}).has;
}

/** Also matches Unicode variants that may share contents or are both missing. */
export function createPotentialPathMatcher(
	paths: readonly string[],
	useCaseSensitiveFileNames: boolean,
): PathMatcher {
	return createPathMatcher(paths, {
		conservative: true,
		useCaseSensitiveFileNames,
	});
}

function createPathMatcher(
	paths: readonly string[],
	{
		conservative,
		useCaseSensitiveFileNames,
	}: { conservative: boolean; useCaseSensitiveFileNames: boolean },
): PathMatcher {
	const exactPaths = new Set<string>();
	const unicodeVariants = new Map<string, string[]>();
	const add = (filePath: string): void => {
		const normalizedPath = normalizePathForComparison(
			filePath,
			useCaseSensitiveFileNames,
		);
		exactPaths.add(normalizedPath);
		const unicodeKey = normalizedPath.normalize("NFD");
		const variants = unicodeVariants.get(unicodeKey) ?? [];
		variants.push(filePath);
		unicodeVariants.set(unicodeKey, variants);
	};
	for (const filePath of paths) {
		add(filePath);
	}

	const has = (filePath: string): boolean => {
		const normalizedPath = normalizePathForComparison(
			filePath,
			useCaseSensitiveFileNames,
		);
		if (exactPaths.has(normalizedPath)) {
			return true;
		}
		const variants = unicodeVariants.get(normalizedPath.normalize("NFD"));
		if (variants === undefined) {
			return false;
		}
		const stat = lstatIfExists(filePath);
		if (stat === undefined) {
			return (
				conservative &&
				variants.some((variant) => lstatIfExists(variant) === undefined)
			);
		}
		return variants.some((variant) => {
			const variantStat = lstatIfExists(variant);
			if (variantStat?.dev !== stat.dev || variantStat.ino !== stat.ino) {
				return false;
			}
			if (conservative) {
				return true;
			}
			const parentStat = fs.statSync(path.dirname(filePath));
			const variantParentStat = fs.statSync(path.dirname(variant));
			if (
				parentStat.dev !== variantParentStat.dev ||
				parentStat.ino !== variantParentStat.ino
			) {
				return false;
			}
			const name = path.basename(filePath);
			const variantName = path.basename(variant);
			if (name === variantName) {
				return true;
			}
			// Two names in one directory can be distinct hard links to the same file.
			const names = fs.readdirSync(path.dirname(filePath));
			return !names.includes(name) || !names.includes(variantName);
		});
	};
	return { add, has };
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

/** Use only for refusals: missing Unicode variants may refer to the same entry. */
export function isPossiblyInside(
	dirPath: string,
	filePath: string,
	useCaseSensitiveFileNames: boolean,
): boolean {
	if (isPathInside(dirPath, filePath, useCaseSensitiveFileNames)) {
		return true;
	}
	const normalizedDirPath = normalizePathForComparison(
		dirPath,
		useCaseSensitiveFileNames,
	).normalize("NFD");
	const normalizedFilePath = normalizePathForComparison(
		filePath,
		useCaseSensitiveFileNames,
	).normalize("NFD");
	if (!isPathInside(normalizedDirPath, normalizedFilePath, true)) {
		return false;
	}
	const relativePath = path.relative(normalizedDirPath, normalizedFilePath);
	let ancestorPath = path.resolve(filePath);
	for (
		let remaining = relativePath.split(path.sep).filter(Boolean).length;
		remaining > 0;
		remaining--
	) {
		ancestorPath = path.dirname(ancestorPath);
	}
	return createPotentialPathMatcher([dirPath], useCaseSensitiveFileNames).has(
		ancestorPath,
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
