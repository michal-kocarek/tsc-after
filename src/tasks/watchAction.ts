import os from "node:os";
import path from "node:path";

import type { CleanupPlan, PendingRemoval } from "../common/cleanup.ts";
import type { Watches, WatchHandlers, WatchTarget } from "../common/watch.ts";

import { resolveCleanupRoots } from "../common/cleanup.ts";
import { displayPath, lstatIfExists, realpath } from "../common/paths.ts";
import { loadProjectWithCompiler, type Project } from "../common/project.ts";
import {
	getOutputDirPaths,
	getSourceCandidatePaths,
} from "../common/sourceCandidates.ts";
import { loadCompiler } from "../common/typescript/loadCompiler.ts";
import {
	assertWatchSupported,
	type ParsedCliArgs,
	printError,
	printStatus,
} from "../common/util.ts";
import {
	createWatches,
	replaceWatches,
	resolveWatchTargets,
} from "../common/watch.ts";
import {
	applyCycle,
	type CyclePlan,
	planCycle,
	reportCycle,
} from "./mainAction.ts";
import {
	type AppliedCycle,
	createWatchController,
	type PreparedCycle,
} from "./watchController.ts";

const SHUTDOWN_SIGNALS = [
	"SIGINT",
	"SIGTERM",
] as const satisfies NodeJS.Signals[];

type Verdict = CleanupPlan[number]["verdicts"][number];

/**
 * Runs `tsc-after --watch` until a shutdown signal arrives, then ends the
 * process by that signal like `tsc --watch` does; rejects on an unexpected error.
 */
export async function watchAction(args: ParsedCliArgs): Promise<void> {
	assertWatchSupported(process.versions.node);

	const cwd = realpath(process.cwd());
	const compiler = await loadCompiler();
	const { noClean, project: projectPath, verbose } = args.values;
	const pendingRemovals = new Map<string, PendingRemoval>();
	let watches: undefined | Watches;
	let watchesFailed = false;
	let hasAnnouncedConfig = false;
	let hasReportedCycle = false;

	const handlers: WatchHandlers = {
		onChange: () => {
			controller.notifyChange();
		},
		onError: (error) => {
			printError(
				`Watching failed: ${error instanceof Error ? error.message : String(error)}`,
			);
			// Only cycles install watches, so the next cycle rebuilds them without racing a replacement.
			watchesFailed = true;
			controller.notifyChange();
		},
	};

	/** Installs watches for `targets`, rebuilding them from scratch after a watcher error. */
	async function installWatches(targets: readonly WatchTarget[]) {
		if (watches === undefined) {
			watches = await createWatches(targets, handlers);
			return;
		}
		if (!watchesFailed) {
			watches = await replaceWatches(watches, targets, handlers);
			return;
		}
		const previous = watches;
		watchesFailed = false;
		try {
			watches = await createWatches(targets, handlers);
		} catch (error) {
			watchesFailed = true;
			throw error;
		}
		await previous.close();
	}

	/** Lets a session whose first load failed recover when the config or a copy source appears. */
	async function installFallbackWatches(): Promise<void> {
		const configPath = path.resolve(cwd, projectPath);
		await installWatches(
			resolveWatchTargets({
				cleanupRootPaths: [],
				configFilePaths: [
					lstatIfExists(configPath)?.isDirectory() === true
						? path.join(configPath, "tsconfig.json")
						: configPath,
				],
				copySourcePaths: args.copyEntries.map(({ source }) =>
					path.resolve(cwd, source),
				),
				homeDirPath: os.homedir(),
				sourceFileNames: [],
				useCaseSensitiveFileNames: compiler.useCaseSensitiveFileNames,
			}),
		);
	}

	async function prepare(cycleStartedAt: number): Promise<PreparedCycle> {
		try {
			const project = loadProjectWithCompiler({ compiler, cwd, projectPath });
			if (!hasAnnouncedConfig) {
				hasAnnouncedConfig = true;
				printStatus(
					`Using tsconfig: ${displayPath(cwd, project.configFilePath)}`,
				);
			}
			await installWatches(
				resolveWatchTargets({
					cleanupRootPaths: resolveCleanupRoots(project, cwd).map(
						({ path: rootPath }) => rootPath,
					),
					configFilePaths: [
						project.configFilePath,
						...project.extendedConfigFilePaths,
					],
					copySourcePaths: args.copyEntries.map(({ source }) =>
						path.resolve(cwd, source),
					),
					homeDirPath: os.homedir(),
					sourceFileNames: project.sourceFileNames,
					useCaseSensitiveFileNames: project.useCaseSensitiveFileNames,
				}),
			);

			const plan = planCycle(args, project, cwd);
			return { apply: () => apply(plan, project, cycleStartedAt) };
		} catch (error) {
			await (
				watches === undefined
					? installFallbackWatches()
					: installWatches(watches.targets)
			).catch(() => undefined);
			throw error;
		}
	}

	function apply(
		plan: CyclePlan,
		project: Project,
		cycleStartedAt: number,
	): AppliedCycle {
		const result = applyCycle(plan, {
			dry: false,
			noClean,
			watch: {
				cycleStartedAt,
				getSourceCandidatePaths: (outputPath) =>
					getSourceCandidatePaths(outputPath, {
						configDirPath: path.dirname(project.configFilePath),
						outputDirPaths: getOutputDirPaths(project),
						rootDir: project.rootDir,
						useCaseSensitiveFileNames: project.useCaseSensitiveFileNames,
					}),
				pendingRemovals,
				useCaseSensitiveFileNames: project.useCaseSensitiveFileNames,
			},
		});
		const verdicts = result.cleanupResults.flatMap((root) => root.verdicts);
		const changedFiles =
			verdicts.some(isRemoval) ||
			result.copyPlan.some(({ type }) => type === "copyFile");
		const heldBack = verdicts.filter((verdict) => verdict.type === "heldBack");
		const retryTimes = heldBack.map(({ retryAt }) => retryAt);

		return {
			changedFiles,
			heldBackPaths: heldBack.map(({ path: heldBackPath }) =>
				displayPath(cwd, heldBackPath),
			),
			report: () => {
				if (!hasReportedCycle || changedFiles || verbose) {
					reportCycle(result, cwd, {
						dry: false,
						hasCopyEntries: args.copyEntries.length > 0,
						noClean,
						printSummary: printStatus,
						verbose,
					});
				}
				hasReportedCycle = true;
			},
			retryAt: retryTimes.length === 0 ? undefined : Math.min(...retryTimes),
		};
	}

	const controller = createWatchController({
		close: () => closeResources(),
		cycle: { prepare },
		verbose,
	});
	let shutdownSignal: (typeof SHUTDOWN_SIGNALS)[number] | undefined;

	async function closeResources(): Promise<void> {
		try {
			await watches?.close();
		} finally {
			compiler.close();
		}
	}

	const shutdownHandlers = SHUTDOWN_SIGNALS.map((signal) => {
		const handler = () => {
			removeShutdownHandlers();
			shutdownSignal = signal;
			// `done` carries shutdown failures to the session awaiting it below.
			controller.stop().catch(() => undefined);
		};
		return { handler, signal };
	});
	function removeShutdownHandlers(): void {
		for (const { handler, signal } of shutdownHandlers) {
			process.removeListener(signal, handler);
		}
	}
	for (const { handler, signal } of shutdownHandlers) {
		process.on(signal, handler);
	}

	controller.start();
	try {
		await controller.done;
		if (shutdownSignal !== undefined) {
			// The handler prevents the default signal termination; re-send it after cleanup
			// so the parent sees termination by signal rather than a normal exit.
			process.kill(process.pid, shutdownSignal);
		}
	} finally {
		removeShutdownHandlers();
	}
}

function isRemoval(verdict: Verdict): boolean {
	return verdict.type === "removeFile" || verdict.type === "removeDir";
}
