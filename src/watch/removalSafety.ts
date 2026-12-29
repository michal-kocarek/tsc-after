import fs from "node:fs";
import path from "node:path";

import type {
	WatchCleanupHoldBackReason,
	WatchCleanupOptions,
} from "../common/cleanup.ts";
import type { Project } from "../common/project.ts";

import {
	WATCH_CONFIRM_DELAY_MS,
	WATCH_MTIME_MARGIN_MS,
} from "../common/constants.ts";
import { isNodeErrorOf } from "../common/errors.ts";
import { lstatIfExists, normalizePathForComparison } from "../common/paths.ts";
import {
	getOutputDirPaths,
	getSourceCandidatePaths,
} from "./sourceCandidates.ts";

interface PendingRemoval {
	firstPlannedAt: number;
	mtimeMs: number;
	size: number;
}

/** Owns watch-mode removal confirmation and source-change safety across cycles. */
export class WatchRemovalSafety {
	private readonly pendingRemovals = new Map<string, PendingRemoval>();

	getCleanupOptions(
		project: Pick<
			Project,
			| "configFilePath"
			| "declarationDir"
			| "outDir"
			| "rootDir"
			| "useCaseSensitiveFileNames"
		>,
		cycleStartedAt: number,
	): WatchCleanupOptions {
		const outputDirPaths = getOutputDirPaths(project);
		const getCandidates = (outputPath: string) =>
			getSourceCandidatePaths(outputPath, {
				configDirPath: path.dirname(project.configFilePath),
				outputDirPaths,
				rootDir: project.rootDir,
				useCaseSensitiveFileNames: project.useCaseSensitiveFileNames,
			});

		return {
			holdBackRemoval: (verdict) =>
				this.holdBackRemoval({
					cycleStartedAt,
					getCandidates,
					useCaseSensitiveFileNames: project.useCaseSensitiveFileNames,
					verdict,
				}),
			reconcilePendingRemovals: (plannedRemovalPaths) => {
				this.reconcilePendingRemovals(
					plannedRemovalPaths,
					project.useCaseSensitiveFileNames,
				);
			},
			useCaseSensitiveFileNames: project.useCaseSensitiveFileNames,
		};
	}

	private holdBackRemoval({
		cycleStartedAt,
		getCandidates,
		useCaseSensitiveFileNames,
		verdict,
	}: {
		cycleStartedAt: number;
		getCandidates: (outputPath: string) => readonly string[];
		useCaseSensitiveFileNames: boolean;
		verdict: { path: string; type: "removeDir" | "removeFile" };
	}): undefined | { reason: WatchCleanupHoldBackReason; retryAt: number } {
		const stat = fs.lstatSync(verdict.path);
		const key = normalizePathForComparison(
			verdict.path,
			useCaseSensitiveFileNames,
		);
		const entry = this.pendingRemovals.get(key);
		if (entry?.mtimeMs !== stat.mtimeMs || entry.size !== stat.size) {
			this.pendingRemovals.set(key, {
				firstPlannedAt: cycleStartedAt,
				mtimeMs: stat.mtimeMs,
				size: stat.size,
			});
			return {
				reason: "awaiting confirmation",
				retryAt: cycleStartedAt + WATCH_CONFIRM_DELAY_MS,
			};
		}
		if (entry.firstPlannedAt > cycleStartedAt - WATCH_CONFIRM_DELAY_MS) {
			return {
				reason: "awaiting confirmation",
				retryAt: entry.firstPlannedAt + WATCH_CONFIRM_DELAY_MS,
			};
		}

		if (stat.mtimeMs >= cycleStartedAt - WATCH_MTIME_MARGIN_MS) {
			return {
				reason: "recently modified",
				retryAt: stat.mtimeMs + WATCH_MTIME_MARGIN_MS + 1,
			};
		}

		if (verdict.type === "removeFile") {
			for (const candidatePath of getCandidates(verdict.path)) {
				let candidateStat: fs.Stats | undefined;
				try {
					candidateStat = lstatIfExists(candidatePath);
				} catch (error) {
					if (!isNodeErrorOf(error, Error, "ELOOP")) {
						throw error;
					}
					// An inaccessible candidate cannot prove the source is unchanged; retry safely.
					entry.firstPlannedAt = cycleStartedAt;
					return {
						reason: "source file changed",
						retryAt: cycleStartedAt + WATCH_CONFIRM_DELAY_MS,
					};
				}
				if (
					candidateStat !== undefined &&
					candidateStat.ctimeMs >= entry.firstPlannedAt - WATCH_MTIME_MARGIN_MS
				) {
					entry.firstPlannedAt = cycleStartedAt;
					return {
						reason: "source file changed",
						retryAt: cycleStartedAt + WATCH_CONFIRM_DELAY_MS,
					};
				}
			}
		}

		this.pendingRemovals.delete(key);
		return undefined;
	}

	private reconcilePendingRemovals(
		plannedRemovalPaths: readonly string[],
		useCaseSensitiveFileNames: boolean,
	): void {
		const plannedKeys = new Set(
			plannedRemovalPaths.map((filePath) =>
				normalizePathForComparison(filePath, useCaseSensitiveFileNames),
			),
		);
		for (const key of this.pendingRemovals.keys()) {
			if (!plannedKeys.has(key)) {
				this.pendingRemovals.delete(key);
			}
		}
	}
}
