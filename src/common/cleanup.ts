import fs from "node:fs";
import path from "node:path";

import type { Project } from "./project.ts";

import { WATCH_CONFIRM_DELAY_MS, WATCH_MTIME_MARGIN_MS } from "./constants.ts";
import { assertUnreachable, isNodeErrorOf, UserError } from "./errors.ts";
import {
	classifyDirEntry,
	displayPath,
	isPathInside,
	lstatIfExists,
	normalizedAncestorDirPaths,
	normalizePathForComparison,
	realpath,
} from "./paths.ts";

export type CleanupPlan = readonly RootCleanup[];

export interface CleanupRoot {
	name: "declarationDir" | "outDir";
	path: string;
	relativePath: string;
}

export interface PendingRemoval {
	firstPlannedAt: number;
	mtimeMs: number;
	size: number;
}

export interface WatchCleanupOptions {
	/** `Date.now()` at the cycle's start, taken by the controller. */
	cycleStartedAt: number;
	/** Files that could produce the output; extra candidates only keep more. */
	getSourceCandidatePaths: (
		outputPath: string,
		root: CleanupRoot,
	) => readonly string[];

	/**
	 * Keyed by `normalizePathForComparison`; owned by the controller across
	 * cycles and mutated by `applyCleanup`.
	 */
	pendingRemovals: Map<string, PendingRemoval>;
	useCaseSensitiveFileNames: boolean;
}

type HoldBackReason =
	"awaiting confirmation" | "recently modified" | "source file changed";

interface RootCleanup {
	root: CleanupRoot;
	verdicts: readonly Verdict[];
}

type SkipReason =
	| "busy directory"
	| "copy destination"
	| "copy destination directory"
	| "different device"
	| "directory not empty"
	| "expected output file"
	| "symbolic link"
	| "unknown file type";

type Verdict =
	| { path: string; reason: HoldBackReason; retryAt: number; type: "heldBack" }
	| { path: string; reason: SkipReason; type: "skipped" }
	| { path: string; type: "removeDir" }
	| { path: string; type: "removeFile" };

/**
 * Plans the removal of stale outputs from each cleanup root without changing
 * anything, refusing roots that are unsafe to clean.
 * A path inside outDir always belongs to outDir, even when outDir is nested in
 * declarationDir.
 */
interface CleanupReadOptions {
	getKeepReason: (filePath: string) => SkipReason | undefined;
	isCopyDestinationDir: (dirPath: string) => boolean;
	isDirOwnedElsewhere: (dirPath: string) => boolean | undefined;
}

export function planCleanup(
	project: Pick<
		Project,
		"outDir" | "outputPaths" | "useCaseSensitiveFileNames"
	>,
	roots: readonly CleanupRoot[],
	copyDestinations: readonly string[],
): CleanupPlan {
	const { outDir, useCaseSensitiveFileNames } = project;
	const normalizedOutputPaths = new Set(
		[...project.outputPaths].map((filePath) =>
			normalizePathForComparison(filePath, useCaseSensitiveFileNames),
		),
	);
	const normalizedCopyDestinations = new Set(
		copyDestinations.map((filePath) =>
			normalizePathForComparison(filePath, useCaseSensitiveFileNames),
		),
	);
	const normalizedCopyDestinationDirs = new Set(
		copyDestinations.flatMap((filePath) =>
			normalizedAncestorDirPaths(filePath, outDir, useCaseSensitiveFileNames),
		),
	);
	const isCopyDestinationDir = (dirPath: string) =>
		normalizedCopyDestinationDirs.has(
			normalizePathForComparison(dirPath, useCaseSensitiveFileNames),
		);
	const getKeepReason = (filePath: string): SkipReason | undefined => {
		const normalizedPath = normalizePathForComparison(
			filePath,
			useCaseSensitiveFileNames,
		);
		if (normalizedCopyDestinations.has(normalizedPath)) {
			return "copy destination";
		}
		if (normalizedOutputPaths.has(normalizedPath)) {
			return "expected output file";
		}
		return undefined;
	};

	let outDirIsRemoved = false;
	const plan: RootCleanup[] = [];
	for (const root of roots) {
		const verdicts = readCleanupRoot(root.path, {
			getKeepReason,
			isCopyDestinationDir,
			isDirOwnedElsewhere: (dirPath) => {
				if (
					root.name === "outDir" ||
					!isPathInside(outDir, dirPath, useCaseSensitiveFileNames)
				) {
					return undefined;
				}
				return outDirIsRemoved;
			},
		});
		if (root.name === "outDir") {
			outDirIsRemoved = verdicts.some(
				(verdict) => verdict.type === "removeDir" && verdict.path === root.path,
			);
		}
		plan.push({ root, verdicts });
	}

	return plan;
}

/**
 * Removes what the plan marks for removal, contents before their directories.
 * Returns the plan's verdicts, with a busy cleanup root reported as skipped.
 * In watch mode, holds back removals that aren't yet safe (ADR-0001) and never
 * removes a cleanup root; the controller guarantees that a discarded plan never
 * reaches this function.
 */
export function applyCleanup(
	plan: CleanupPlan,
	{ dry, watch }: { dry: boolean; watch: undefined | WatchCleanupOptions },
): CleanupPlan {
	if (dry) {
		return plan;
	}

	// Paths that stay, so every planned ancestor directory must stay too.
	const keptPaths: string[] = [];
	const result = plan.map(({ root, verdicts }) => ({
		root,
		verdicts: verdicts.flatMap((verdict): Verdict[] => {
			if (watch !== undefined) {
				if (verdict.type === "removeDir" && verdict.path === root.path) {
					keptPaths.push(verdict.path);
					return [];
				}
				if (
					verdict.type === "removeDir" &&
					keptPaths.some((keptPath) =>
						isPathInside(
							verdict.path,
							keptPath,
							watch.useCaseSensitiveFileNames,
						),
					)
				) {
					return [
						{
							path: verdict.path,
							reason: "directory not empty",
							type: "skipped",
						},
					];
				}
				if (verdict.type === "removeDir" || verdict.type === "removeFile") {
					const heldBack = holdBackRemoval(verdict, root, watch);
					if (heldBack !== undefined) {
						keptPaths.push(heldBack.path);
						return [heldBack];
					}
				}
			}
			return [removeVerdictPath(verdict, root)];
		}),
	}));

	if (watch !== undefined) {
		const plannedKeys = new Set(
			plan.flatMap(({ verdicts }) =>
				verdicts
					.filter(({ type }) => type === "removeDir" || type === "removeFile")
					.map(({ path: verdictPath }) =>
						normalizePathForComparison(
							verdictPath,
							watch.useCaseSensitiveFileNames,
						),
					),
			),
		);
		for (const key of watch.pendingRemovals.keys()) {
			if (!plannedKeys.has(key)) {
				watch.pendingRemovals.delete(key);
			}
		}
	}

	return result;
}

export function resolveCleanupRoots(
	project: Pick<
		Project,
		| "declarationDir"
		| "outDir"
		| "sourceFileNames"
		| "useCaseSensitiveFileNames"
	>,
	cwd: string,
): CleanupRoot[] {
	const { declarationDir, outDir, useCaseSensitiveFileNames } = project;
	const roots: CleanupRoot[] = [
		{
			name: "outDir",
			path: outDir,
			relativePath: displayPath(cwd, outDir),
		},
	];
	if (declarationDir !== undefined) {
		roots.push({
			name: "declarationDir",
			path: declarationDir,
			relativePath: displayPath(cwd, declarationDir),
		});
	}

	for (const root of roots) {
		if (
			!isPathInside(cwd, root.path, useCaseSensitiveFileNames) ||
			isPathInside(root.path, cwd, useCaseSensitiveFileNames)
		) {
			throw new UserError(
				`Refusing to traverse outside safe paths containing tsconfig to process ${root.name}.`,
			);
		}

		let componentPath = cwd;
		for (const component of path.relative(cwd, root.path).split(path.sep)) {
			componentPath = path.join(componentPath, component);
			const stat = lstatIfExists(componentPath);
			if (stat === undefined) {
				break;
			}
			if (stat.isSymbolicLink()) {
				throw new UserError(
					`Refusing to clean ${root.name} through a symbolic link: ${root.relativePath}.`,
				);
			}
			if (!stat.isDirectory()) {
				throw new UserError(
					notADirectoryError(root, displayPath(cwd, componentPath)),
				);
			}
		}

		for (const file of project.sourceFileNames) {
			const filePath = path.resolve(cwd, file);
			let realFilePath = filePath;
			try {
				realFilePath = realpath(filePath);
			} catch (error) {
				if (!isNodeErrorOf(error, Error, "ENOENT")) {
					throw error;
				}
			}
			if (
				isPathInside(root.path, filePath, useCaseSensitiveFileNames) ||
				isPathInside(root.path, realFilePath, useCaseSensitiveFileNames)
			) {
				throw new UserError(
					`Refusing to clean ${root.name} '${root.relativePath}': it contains source file '${displayPath(cwd, file)}'.`,
				);
			}
		}
	}

	return roots.filter(
		(root) =>
			root.name === "outDir" ||
			!isPathInside(outDir, root.path, useCaseSensitiveFileNames),
	);
}

/**
 * Checks one planned removal right before it happens, in the order of the
 * confirmation delay, the freshness guard, and the source check (files only).
 * Returns the hold-back, or `undefined` once the removal may proceed.
 */
function holdBackRemoval(
	verdict: { path: string; type: "removeDir" | "removeFile" },
	root: CleanupRoot,
	{
		cycleStartedAt,
		getSourceCandidatePaths,
		pendingRemovals,
		useCaseSensitiveFileNames,
	}: WatchCleanupOptions,
): Extract<Verdict, { type: "heldBack" }> | undefined {
	const stat = fs.lstatSync(verdict.path);
	const key = normalizePathForComparison(
		verdict.path,
		useCaseSensitiveFileNames,
	);
	const heldBack = (
		reason: HoldBackReason,
		retryAt: number,
	): Extract<Verdict, { type: "heldBack" }> => ({
		path: verdict.path,
		reason,
		retryAt,
		type: "heldBack",
	});

	const entry = pendingRemovals.get(key);
	if (entry?.mtimeMs !== stat.mtimeMs || entry.size !== stat.size) {
		pendingRemovals.set(key, {
			firstPlannedAt: cycleStartedAt,
			mtimeMs: stat.mtimeMs,
			size: stat.size,
		});
		return heldBack(
			"awaiting confirmation",
			cycleStartedAt + WATCH_CONFIRM_DELAY_MS,
		);
	}
	if (entry.firstPlannedAt > cycleStartedAt - WATCH_CONFIRM_DELAY_MS) {
		return heldBack(
			"awaiting confirmation",
			entry.firstPlannedAt + WATCH_CONFIRM_DELAY_MS,
		);
	}

	if (stat.mtimeMs >= cycleStartedAt - WATCH_MTIME_MARGIN_MS) {
		return heldBack(
			"recently modified",
			stat.mtimeMs + WATCH_MTIME_MARGIN_MS + 1,
		);
	}

	if (verdict.type === "removeFile") {
		for (const candidatePath of getSourceCandidatePaths(verdict.path, root)) {
			const candidateStat = lstatIfExists(candidatePath);
			if (
				candidateStat !== undefined &&
				candidateStat.ctimeMs >= entry.firstPlannedAt - WATCH_MTIME_MARGIN_MS
			) {
				entry.firstPlannedAt = cycleStartedAt;
				return heldBack(
					"source file changed",
					cycleStartedAt + WATCH_CONFIRM_DELAY_MS,
				);
			}
		}
	}

	pendingRemovals.delete(key);
	return undefined;
}

function notADirectoryError(root: CleanupRoot, componentPath: string): string {
	return `Refusing to clean ${root.name} '${root.relativePath}': '${componentPath}' is not a directory.`;
}

function removeVerdictPath(verdict: Verdict, root: CleanupRoot): Verdict {
	switch (verdict.type) {
		case "heldBack":
		case "skipped":
			return verdict;
		case "removeDir":
			try {
				fs.rmdirSync(verdict.path);
			} catch (error) {
				if (
					verdict.path === root.path &&
					isNodeErrorOf(error, Error, "EBUSY")
				) {
					return {
						path: verdict.path,
						reason: "busy directory",
						type: "skipped",
					};
				}
				throw error;
			}
			return verdict;
		case "removeFile":
			fs.rmSync(verdict.path, { recursive: false });
			return verdict;
		default:
			return assertUnreachable(verdict);
	}
}

/**
 * Walks a cleanup root, listing contents before their directory.
 * `isDirOwnedElsewhere` returns `undefined` for a directory this root owns, or
 * whether another root's plan removes it.
 */
function readCleanupRoot(
	rootPath: string,
	{
		getKeepReason,
		isCopyDestinationDir,
		isDirOwnedElsewhere,
	}: CleanupReadOptions,
): Verdict[] {
	if (lstatIfExists(rootPath) === undefined) {
		return [];
	}

	return readDir(rootPath);

	function readDir(dirPath: string): Verdict[] {
		const verdicts: Verdict[] = [];
		const stat = fs.lstatSync(dirPath);

		if (!stat.isDirectory()) {
			throw new UserError(`Not a directory ${dirPath}!`);
		}

		let dirIsEmpty = true;
		for (const child of fs.readdirSync(dirPath).sort()) {
			const fullPath = path.join(dirPath, child);
			const fullPathStat = fs.lstatSync(fullPath);
			const kind = classifyDirEntry(fullPathStat, stat);

			switch (kind) {
				case "differentDevice":
					verdicts.push({
						path: fullPath,
						reason: "different device",
						type: "skipped",
					});
					dirIsEmpty = false;
					continue;
				case "symbolicLink":
					verdicts.push({
						path: fullPath,
						reason: "symbolic link",
						type: "skipped",
					});
					dirIsEmpty = false;
					continue;
				case "file": {
					const keepReason = getKeepReason(fullPath);
					if (keepReason !== undefined) {
						verdicts.push({
							path: fullPath,
							reason: keepReason,
							type: "skipped",
						});
						dirIsEmpty = false;
						continue;
					}
					verdicts.push({ path: fullPath, type: "removeFile" });
					continue;
				}
				case "directory": {
					const isRemovedElsewhere = isDirOwnedElsewhere(fullPath);
					if (isRemovedElsewhere !== undefined) {
						if (!isRemovedElsewhere) {
							dirIsEmpty = false;
						}
						continue;
					}
					const childVerdicts = readDir(fullPath);
					verdicts.push(...childVerdicts);
					if (childVerdicts.some((verdict) => verdict.type === "skipped")) {
						dirIsEmpty = false;
					}
					continue;
				}
				case "unknown":
					verdicts.push({
						path: fullPath,
						reason: "unknown file type",
						type: "skipped",
					});
					dirIsEmpty = false;
					continue;
				default:
					assertUnreachable(kind);
			}
		}

		if (isCopyDestinationDir(dirPath)) {
			verdicts.push({
				path: dirPath,
				reason: "copy destination directory",
				type: "skipped",
			});
		} else if (dirIsEmpty) {
			verdicts.push({ path: dirPath, type: "removeDir" });
		} else {
			verdicts.push({
				path: dirPath,
				reason: "directory not empty",
				type: "skipped",
			});
		}

		return verdicts;
	}
}
