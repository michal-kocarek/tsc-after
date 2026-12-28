import {
	applyCleanup,
	type CleanupPlan,
	type CleanupRoot,
	planCleanup,
	resolveCleanupRoots,
	type WatchCleanupOptions,
} from "../common/cleanup.ts";
import { binName } from "../common/constants.ts";
import { applyCopy, type CopyPlan, planCopy } from "../common/copy.ts";
import { assertUnreachable } from "../common/errors.ts";
import { displayPath, realpath } from "../common/paths.ts";
import { loadProject, type Project } from "../common/project.ts";
import { type ParsedCliArgs, print, styleText } from "../common/util.ts";

const verbs = {
	dry: {
		copy: "Would copy",
		remove: "Would remove",
		removeAfterCopy: "remove",
	},
	past: { copy: "Copied", remove: "Removed", removeAfterCopy: "removed" },
} as const;

/** What one cycle intends to do; produced without changing anything. */
export interface CyclePlan {
	cleanupPlan: CleanupPlan;
	copyPlan: CopyPlan;
	roots: readonly CleanupRoot[];
}

/** What one cycle did, or would do with `--dry`. */
export interface ApplyCycleOptions {
	dry: boolean;
	noClean: boolean;
	watch: undefined | WatchCleanupOptions;
}

export interface CycleResult {
	cleanupResults: CleanupPlan;
	copyPlan: CopyPlan;
	roots: readonly CleanupRoot[];
}

export interface ReportCycleOptions {
	dry: boolean;
	hasCopyEntries: boolean;
	noClean: boolean;
	/** Prints summary lines; verbose detail lines are always printed plain. */
	printSummary: (message: string) => void;
	verbose: boolean;
}

export async function mainAction(args: ParsedCliArgs): Promise<void> {
	const cwd = realpath(process.cwd());
	const project = await loadProject(args.values.project, cwd);
	print(`Using tsconfig: ${displayPath(cwd, project.configFilePath)}`);

	const { dry, noClean, verbose } = args.values;
	const result = applyCycle(planCycle(args, project, cwd), {
		dry,
		noClean,
		watch: undefined,
	});
	reportCycle(result, cwd, {
		dry,
		hasCopyEntries: args.copyEntries.length > 0,
		noClean,
		printSummary: print,
		verbose,
	});
}

/** Plans copying and cleanup without changing anything. */
export function planCycle(
	args: Pick<ParsedCliArgs, "copyEntries">,
	project: Project,
	cwd: string,
): CyclePlan {
	const roots = resolveCleanupRoots(project, cwd);
	const copyPlan = planCopy(args.copyEntries, project, roots, cwd);
	const cleanupPlan = planCleanup(
		project,
		roots,
		copyPlan.map(({ destinationPath }) => destinationPath),
	);

	return { cleanupPlan, copyPlan, roots };
}

/** Applies cleanup, then copying, synchronously. */
export function applyCycle(
	{ cleanupPlan, copyPlan, roots }: CyclePlan,
	{ dry, noClean, watch }: ApplyCycleOptions,
): CycleResult {
	const cleanupResults = noClean
		? []
		: applyCleanup(cleanupPlan, { dry, watch });
	applyCopy(copyPlan, { dry });

	return { cleanupResults, copyPlan, roots };
}

export function reportCycle(
	{ cleanupResults, copyPlan, roots }: CycleResult,
	cwd: string,
	{ dry, hasCopyEntries, noClean, printSummary, verbose }: ReportCycleOptions,
): void {
	reportCleanupVerdicts(cleanupResults, cwd, { dry, verbose });
	reportCopyVerdicts(copyPlan, cwd, { dry, verbose });
	reportSummaries(roots, cleanupResults, copyPlan, {
		dry,
		hasCopyEntries,
		noClean,
		printSummary,
	});
}

function formatCount(count: number, singular: string, plural: string): string {
	return `${count.toFixed()} ${count === 1 ? singular : plural}`;
}

function getNothingToDoLabel(
	root: CleanupRoot,
	noClean: boolean,
	hasCopyEntries: boolean,
): string {
	if (noClean) {
		return "Nothing to copy to";
	}
	if (root.name === "outDir" && hasCopyEntries) {
		return "Nothing to copy or remove from";
	}
	return "Nothing to remove from";
}

function reportCleanupVerdicts(
	results: CleanupPlan,
	cwd: string,
	{ dry, verbose }: { dry: boolean; verbose: boolean },
): void {
	const removeVerb = verbs[dry ? "dry" : "past"].remove;
	for (const { verdicts } of results) {
		for (const verdict of verdicts) {
			const verdictPath = displayPath(cwd, verdict.path);

			switch (verdict.type) {
				case "heldBack":
				case "skipped":
					if (verbose) {
						print(`Skipped (${verdict.reason}): ${verdictPath}`);
					}
					break;
				case "removeDir":
					if (dry || verbose) {
						print(`${removeVerb} empty directory: ${verdictPath}`);
					}
					break;
				case "removeFile":
					if (dry || verbose) {
						print(`${removeVerb} file: ${verdictPath}`);
					}
					break;
				default:
					assertUnreachable(verdict);
			}
		}
	}
}

function reportCopyVerdicts(
	results: CopyPlan,
	cwd: string,
	{ dry, verbose }: { dry: boolean; verbose: boolean },
): void {
	for (const verdict of results) {
		const sourcePath = displayPath(cwd, verdict.sourcePath);
		const destinationPath = displayPath(cwd, verdict.destinationPath);

		if (verdict.type === "copyFile") {
			if (dry || verbose) {
				print(
					`${verbs[dry ? "dry" : "past"].copy} file: ${sourcePath} -> ${destinationPath}`,
				);
			}
		} else if (verbose) {
			print(`Skipped (up to date): ${sourcePath} -> ${destinationPath}`);
		}
	}
}

function reportSummaries(
	roots: readonly CleanupRoot[],
	cleanupResults: CleanupPlan,
	copyResults: CopyPlan,
	{
		dry,
		hasCopyEntries,
		noClean,
		printSummary,
	}: Pick<
		ReportCycleOptions,
		"dry" | "hasCopyEntries" | "noClean" | "printSummary"
	>,
): void {
	const actionVerbs = verbs[dry ? "dry" : "past"];
	const cleanupResultsByRoot = new Map(
		cleanupResults.map(({ root, verdicts }) => [root.path, verdicts]),
	);

	for (const root of roots) {
		if (noClean && root.name !== "outDir") {
			continue;
		}

		const copyCount =
			root.name === "outDir"
				? copyResults.filter(({ type }) => type === "copyFile").length
				: 0;
		const verdicts = cleanupResultsByRoot.get(root.path) ?? [];
		const fileCount = verdicts.filter(
			({ type }) => type === "removeFile",
		).length;
		const dirCount = verdicts.filter(({ type }) => type === "removeDir").length;
		const removeParts: string[] = [];
		if (fileCount > 0) {
			removeParts.push(formatCount(fileCount, "file", "files"));
		}
		if (dirCount > 0) {
			removeParts.push(
				formatCount(dirCount, "empty directory", "empty directories"),
			);
		}

		const actionParts: string[] = [];
		if (copyCount > 0) {
			actionParts.push(
				`${actionVerbs.copy} ${formatCount(copyCount, "file", "files")}`,
			);
		}
		if (!noClean && removeParts.length > 0) {
			const removeVerb =
				copyCount > 0 ? actionVerbs.removeAfterCopy : actionVerbs.remove;
			actionParts.push(`${removeVerb} ${removeParts.join(" and ")}`);
		}

		if (actionParts.length === 0) {
			if (dry || roots.length > 1) {
				const nothingToDo = getNothingToDoLabel(root, noClean, hasCopyEntries);
				printSummary(
					`${binName}: ${nothingToDo} ${styleText("italic", root.relativePath)}`,
				);
			}
			continue;
		}

		const preposition =
			copyCount > 0 && removeParts.length === 0 ? "to" : "from";
		printSummary(
			`${binName}: ${actionParts.join(" and ")} ${preposition} ${styleText("italic", root.relativePath)}`,
		);
	}
}
