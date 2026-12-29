import fs from "node:fs";
import path from "node:path";

import type { Project } from "./project.ts";

import { assertUnreachable, isNodeErrorOf, UserError } from "./errors.ts";
import {
	classifyDirEntry,
	displayPath,
	findUnsafeDirectoryComponent,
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

export type WatchCleanupHoldBackReason =
	"awaiting confirmation" | "recently modified" | "source file changed";

export interface WatchCleanupOptions {
	holdBackRemoval: (
		verdict: { path: string; type: "removeDir" | "removeFile" },
		root: CleanupRoot,
	) => undefined | { reason: WatchCleanupHoldBackReason; retryAt: number };
	reconcilePendingRemovals: (plannedRemovalPaths: readonly string[]) => void;
	useCaseSensitiveFileNames: boolean;
}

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
	| { path: string; reason: SkipReason; type: "skipped" }
	| {
			path: string;
			reason: WatchCleanupHoldBackReason;
			retryAt: number;
			type: "heldBack";
	  }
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
					const holdBackDecision = watch.holdBackRemoval(verdict, root);
					if (holdBackDecision !== undefined) {
						keptPaths.push(verdict.path);
						return [
							{
								...holdBackDecision,
								path: verdict.path,
								type: "heldBack",
							},
						];
					}
				}
			}
			return [removeVerdictPath(verdict, root)];
		}),
	}));

	if (watch !== undefined) {
		watch.reconcilePendingRemovals(
			plan.flatMap(({ verdicts }) =>
				verdicts
					.filter(({ type }) => type === "removeDir" || type === "removeFile")
					.map(({ path: verdictPath }) => verdictPath),
			),
		);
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

		const components = path
			.relative(
				normalizePathForComparison(cwd, useCaseSensitiveFileNames),
				normalizePathForComparison(root.path, useCaseSensitiveFileNames),
			)
			.split(path.sep);
		if (
			components.some(
				(component) =>
					component.startsWith(".") || component === "node_modules",
			)
		) {
			throw new UserError(
				`Refusing to clean ${root.name} '${root.relativePath}': its path contains a dot-prefixed or 'node_modules' directory.`,
			);
		}

		const unsafeComponent = findUnsafeDirectoryComponent(cwd, root.path);
		if (unsafeComponent?.reason === "symbolicLink") {
			throw new UserError(
				`Refusing to clean ${root.name} through a symbolic link: ${root.relativePath}.`,
			);
		}
		if (unsafeComponent !== undefined) {
			throw new UserError(
				notADirectoryError(root, displayPath(cwd, unsafeComponent.path)),
			);
		}

		if (lstatIfExists(path.join(root.path, ".git")) !== undefined) {
			throw new UserError(
				`Refusing to clean ${root.name} '${root.relativePath}': it contains '.git'.`,
			);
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
