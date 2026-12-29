import fs from "node:fs";
import path from "node:path";

import type { CleanupRoot } from "./cleanup.ts";
import type { Project } from "./project.ts";

import { assertUnreachable, isNodeErrorOf, UserError } from "./errors.ts";
import {
	classifyDirEntry,
	createPotentialPathMatcher,
	displayPath,
	findUnsafeDirectoryComponent,
	isPathInside,
	isPossiblyInside,
	lstatIfExists,
	normalizedAncestorDirPaths,
	normalizePathForComparison,
	realpath,
} from "./paths.ts";

const MODIFIED_TIME_TOLERANCE_MS = 1;

export interface CopyEntry {
	destination: string;
	source: string;
}

export type CopyPlan = readonly CopyVerdict[];

interface CopyFile {
	destinationPath: string;
	sourcePath: string;
	sourceStat: fs.Stats;
}

type CopySourceKind = "directory" | "file";

type CopyVerdict =
	| {
			destinationPath: string;
			reason: "up to date";
			sourcePath: string;
			type: "skipped";
	  }
	| { destinationPath: string; sourcePath: string; type: "copyFile" };

/**
 * Uses rsync's default quick-check fields (size and modified time), not its
 * exact implementation. The strict &lt;1 ms tolerance is this project's policy,
 * not an rsync rule; it absorbs small timestamp differences after `utimesSync`
 * because Node.js documents stat timestamp precision as platform-specific.
 * This metadata check can miss same-size content changes that preserve mtime.
 * Sources: https://rsync.samba.org/ftp/rsync/rsync.1.html and
 * https://nodejs.org/api/fs.html#stat-time-values.
 */
export function isFileUpToDate(
	sourceStat: Pick<fs.Stats, "mtimeMs" | "size">,
	destinationStat: Pick<fs.Stats, "mtimeMs" | "size">,
): boolean {
	return (
		sourceStat.size === destinationStat.size &&
		Math.abs(sourceStat.mtimeMs - destinationStat.mtimeMs) <
			MODIFIED_TIME_TOLERANCE_MS
	);
}

export function parseCopyEntry(value: string): CopyEntry | undefined {
	const separator = value.lastIndexOf(":");

	if (separator <= 0 || separator === value.length - 1) {
		return undefined;
	}

	return {
		destination: value.slice(separator + 1),
		source: value.slice(0, separator),
	};
}

/**
 * Validates every entry without changing files and plans copies that are needed.
 * `cwd` must be a real path.
 */
export function planCopy(
	entries: readonly CopyEntry[],
	project: Pick<
		Project,
		"outDir" | "outputPaths" | "useCaseSensitiveFileNames"
	>,
	roots: readonly CleanupRoot[],
	cwd: string,
): CopyPlan {
	const { outDir, useCaseSensitiveFileNames } = project;
	for (const { destination } of entries) {
		checkDestinationSyntax(destination);
	}

	const copyFiles = entries.flatMap(({ destination, source }) => {
		const validatedSource = validateSource(
			source,
			roots,
			cwd,
			useCaseSensitiveFileNames,
		);
		const destinationPath = resolveDestination(
			destination,
			validatedSource.kind,
			outDir,
			useCaseSensitiveFileNames,
			cwd,
		);

		if (validatedSource.kind === "file") {
			return [
				{
					destinationPath,
					sourcePath: validatedSource.sourcePath,
					sourceStat: validatedSource.sourceStat,
				},
			];
		}

		return listCopyFiles(
			validatedSource.sourcePath,
			destinationPath,
			cwd,
			validatedSource.sourceStat,
		);
	});

	assertDestinationsDoNotConflict(
		copyFiles.map(({ destinationPath }) => destinationPath),
		project.outputPaths,
		outDir,
		useCaseSensitiveFileNames,
		cwd,
	);

	return copyFiles.map(({ destinationPath, sourcePath, sourceStat }) => {
		const destinationStat = validateDestinationPath(
			outDir,
			destinationPath,
			cwd,
		);
		if (
			destinationStat !== undefined &&
			isFileUpToDate(sourceStat, destinationStat)
		) {
			return {
				destinationPath,
				reason: "up to date",
				sourcePath,
				type: "skipped",
			};
		}

		return { destinationPath, sourcePath, type: "copyFile" };
	});
}

/** Creates parent directories and copies planned files unless this is a dry run. */
export function applyCopy(plan: CopyPlan, { dry }: { dry: boolean }): void {
	if (dry) {
		return;
	}

	for (const verdict of plan) {
		if (verdict.type === "copyFile") {
			fs.mkdirSync(path.dirname(verdict.destinationPath), { recursive: true });
			// Read times before copying so concurrent source changes are retried next run.
			const sourceStat = fs.lstatSync(verdict.sourcePath);
			fs.copyFileSync(verdict.sourcePath, verdict.destinationPath);
			fs.utimesSync(
				verdict.destinationPath,
				sourceStat.atimeMs / 1000,
				sourceStat.mtimeMs / 1000,
			);
		}
	}
}

function assertDestinationsDoNotConflict(
	destinationPaths: readonly string[],
	outputPaths: ReadonlySet<string>,
	outDir: string,
	useCaseSensitiveFileNames: boolean,
	cwd: string,
): void {
	const normalizedOutputPaths = createPotentialPathMatcher(
		[...outputPaths],
		useCaseSensitiveFileNames,
	);
	const normalizedOutputAncestorPaths = createPotentialPathMatcher(
		[...outputPaths].flatMap((outputPath) =>
			normalizedAncestorDirPaths(outputPath, outDir, useCaseSensitiveFileNames),
		),
		useCaseSensitiveFileNames,
	);
	const normalizedDestinations = createPotentialPathMatcher(
		[],
		useCaseSensitiveFileNames,
	);
	const normalizedDestinationAncestorPaths = createPotentialPathMatcher(
		[],
		useCaseSensitiveFileNames,
	);

	for (const destinationPath of destinationPaths) {
		const normalizedDestinationPath = normalizePathForComparison(
			destinationPath,
			useCaseSensitiveFileNames,
		);
		const normalizedAncestors = normalizedAncestorDirPaths(
			destinationPath,
			outDir,
			useCaseSensitiveFileNames,
		);

		if (normalizedDestinations.has(normalizedDestinationPath)) {
			throw refusingCopyTo(
				displayPath(cwd, destinationPath),
				"it is shared with another copy destination",
			);
		}
		if (
			normalizedDestinationAncestorPaths.has(normalizedDestinationPath) ||
			normalizedAncestors.some((ancestorPath) =>
				normalizedDestinations.has(ancestorPath),
			)
		) {
			throw refusingCopyTo(
				displayPath(cwd, destinationPath),
				"it is nested with another copy destination",
			);
		}

		const isOutput = normalizedOutputPaths.has(normalizedDestinationPath);
		if (
			isOutput ||
			normalizedOutputAncestorPaths.has(normalizedDestinationPath) ||
			normalizedAncestors.some((ancestorPath) =>
				normalizedOutputPaths.has(ancestorPath),
			)
		) {
			throw refusingCopyTo(
				displayPath(cwd, destinationPath),
				isOutput
					? "it is an output of the project"
					: "it overlaps an output of the project",
			);
		}

		normalizedDestinations.add(normalizedDestinationPath);
		for (const ancestorPath of normalizedAncestors) {
			normalizedDestinationAncestorPaths.add(ancestorPath);
		}
	}
}

function checkDestinationSyntax(destination: string): void {
	if (path.isAbsolute(destination)) {
		throw refusingCopyTo(destination, "destination must be relative to outDir");
	}
	if (destination.split(/[/\\]/u).includes("..")) {
		throw refusingCopyTo(destination, "destination must not contain '..'");
	}
	if (destination.endsWith("/") || destination.endsWith("\\")) {
		throw refusingCopyTo(
			destination,
			"destination must not end with a directory separator",
		);
	}
}

function listCopyFiles(
	sourceDirPath: string,
	destinationDirPath: string,
	cwd: string,
	sourceDirStat: fs.Stats,
): CopyFile[] {
	const sourceDisplayPath = displayPath(cwd, sourceDirPath);
	const copyFiles: CopyFile[] = [];
	const readDir = (
		dirPath: string,
		destinationPath: string,
		parentStat: fs.Stats,
	): void => {
		for (const child of fs.readdirSync(dirPath).sort()) {
			const childPath = path.join(dirPath, child);
			const childStat = fs.lstatSync(childPath);
			// Refusing links and device crossings keeps every entry below the validated real source.
			const kind = classifyDirEntry(childStat, parentStat);

			switch (kind) {
				case "differentDevice":
					throw refusingCopySource(
						sourceDisplayPath,
						`it contains '${displayPath(cwd, childPath)}', which is on a different device`,
					);
				case "directory":
					readDir(childPath, path.join(destinationPath, child), childStat);
					break;
				case "file":
					copyFiles.push({
						destinationPath: path.join(destinationPath, child),
						sourcePath: childPath,
						sourceStat: childStat,
					});
					break;
				case "symbolicLink":
					throw refusingCopySource(
						sourceDisplayPath,
						`it contains '${displayPath(cwd, childPath)}', which is a symbolic link`,
					);
				case "unknown":
					throw refusingCopySource(
						sourceDisplayPath,
						`it contains '${displayPath(cwd, childPath)}', which is not a regular file or directory`,
					);
				default:
					assertUnreachable(kind);
			}
		}
	};

	readDir(sourceDirPath, destinationDirPath, sourceDirStat);
	return copyFiles;
}

function refusingCopySource(source: string, reason: string): UserError {
	return new UserError(`Refusing to copy '${source}': ${reason}.`);
}

function refusingCopyTo(destination: string, reason: string): UserError {
	return new UserError(`Refusing to copy to '${destination}': ${reason}.`);
}

function resolveDestination(
	destination: string,
	sourceKind: CopySourceKind,
	outDir: string,
	useCaseSensitiveFileNames: boolean,
	cwd: string,
): string {
	const destinationPath = path.resolve(outDir, destination);
	if (
		sourceKind === "file" &&
		normalizePathForComparison(destinationPath, useCaseSensitiveFileNames) ===
			normalizePathForComparison(outDir, useCaseSensitiveFileNames)
	) {
		throw refusingCopyTo(
			displayPath(cwd, destinationPath),
			"it resolves to outDir",
		);
	}
	if (!isPathInside(outDir, destinationPath, useCaseSensitiveFileNames)) {
		throw refusingCopyTo(
			displayPath(cwd, destinationPath),
			"destination must be inside outDir",
		);
	}

	return destinationPath;
}

function validateDestinationPath(
	outDir: string,
	destinationPath: string,
	cwd: string,
): fs.Stats | undefined {
	const relativePathFromOutDir = path.relative(outDir, destinationPath);
	const components = relativePathFromOutDir.split(path.sep).filter(Boolean);
	const destinationParentPath =
		components.length === 0 ? outDir : path.dirname(destinationPath);
	const unsafeComponent = findUnsafeDirectoryComponent(
		outDir,
		destinationParentPath,
	);
	if (unsafeComponent !== undefined) {
		const reason =
			unsafeComponent.reason === "symbolicLink"
				? "is a symbolic link"
				: "is not a directory";
		throw refusingCopyTo(
			displayPath(cwd, destinationPath),
			`path component '${displayPath(cwd, unsafeComponent.path)}' ${reason}`,
		);
	}

	const destinationStat = lstatIfExists(destinationPath);
	if (destinationStat?.isSymbolicLink() === true) {
		throw refusingCopyTo(
			displayPath(cwd, destinationPath),
			"it is a symbolic link",
		);
	}
	if (destinationStat !== undefined && !destinationStat.isFile()) {
		throw refusingCopyTo(
			displayPath(cwd, destinationPath),
			"it is not a regular file",
		);
	}

	return destinationStat;
}

function validateSource(
	source: string,
	roots: readonly CleanupRoot[],
	cwd: string,
	useCaseSensitiveFileNames: boolean,
): {
	kind: CopySourceKind;
	sourcePath: string;
	sourceStat: fs.Stats;
} {
	const sourcePath = path.resolve(cwd, source);
	const sourceDisplayPath = displayPath(cwd, sourcePath);
	if (!isPathInside(cwd, sourcePath, useCaseSensitiveFileNames)) {
		throw refusingCopySource(
			sourceDisplayPath,
			"it is outside the current working directory",
		);
	}

	let sourceStat: fs.Stats | undefined;
	try {
		sourceStat = lstatIfExists(sourcePath);
	} catch (error) {
		if (isNodeErrorOf(error, Error, "ELOOP")) {
			// A loop is not a missing source; refuse it without hiding other filesystem errors.
			throw refusingCopySource(
				sourceDisplayPath,
				"its path contains a symbolic-link loop",
			);
		}
		throw error;
	}
	if (sourceStat === undefined) {
		throw refusingCopySource(sourceDisplayPath, "it does not exist");
	}
	if (sourceStat.isSymbolicLink()) {
		throw refusingCopySource(sourceDisplayPath, "it is a symbolic link");
	}
	const kind = sourceStat.isFile()
		? "file"
		: sourceStat.isDirectory()
			? "directory"
			: undefined;
	if (kind === undefined) {
		throw refusingCopySource(
			sourceDisplayPath,
			"it is not a regular file or directory",
		);
	}

	const sourceRealPath = realpath(sourcePath);
	if (!isPathInside(cwd, sourceRealPath, useCaseSensitiveFileNames)) {
		throw refusingCopySource(
			sourceDisplayPath,
			"its real path is outside the current working directory",
		);
	}

	// resolveCleanupRoots guarantees root paths have no symbolic-link components below cwd.
	for (const root of roots) {
		if (
			isPossiblyInside(root.path, sourcePath, useCaseSensitiveFileNames) ||
			isPossiblyInside(root.path, sourceRealPath, useCaseSensitiveFileNames)
		) {
			throw refusingCopySource(
				sourceDisplayPath,
				`it is inside ${root.name} '${displayPath(cwd, root.path)}'`,
			);
		}
		if (
			kind === "directory" &&
			(isPossiblyInside(sourcePath, root.path, useCaseSensitiveFileNames) ||
				isPossiblyInside(sourceRealPath, root.path, useCaseSensitiveFileNames))
		) {
			throw refusingCopySource(
				sourceDisplayPath,
				`it contains ${root.name} '${displayPath(cwd, root.path)}'`,
			);
		}
	}

	return { kind, sourcePath, sourceStat };
}
