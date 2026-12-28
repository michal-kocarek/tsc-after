import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, it } from "vitest";

import {
	applyCleanup,
	type CleanupRoot,
	planCleanup as createCleanupPlan,
	type PendingRemoval,
	resolveCleanupRoots,
	type WatchCleanupOptions,
} from "../cleanup.ts";
import { WATCH_CONFIRM_DELAY_MS, WATCH_MTIME_MARGIN_MS } from "../constants.ts";
import { realpath } from "../paths.ts";

/** Seconds since the epoch for 2001-09-09, long before any cycle below. */
const OLD_TIME_S = 1_000_000_000;
const OLD_MTIME_MS = OLD_TIME_S * 1000;
/** A cycle start far later than `OLD_MTIME_MS` and than any real ctime. */
const CYCLE_MS = 4_000_000_000_000;

describe(applyCleanup, () => {
	it("removes nothing on the first plan and records the pending removal", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const pendingRemovals = new Map<string, PendingRemoval>();

		const result = applyWatch(projectDir, {
			cycleStartedAt: CYCLE_MS,
			pendingRemovals,
		});

		expect(fs.existsSync(stalePath)).toBe(true);
		expect(result).toStrictEqual([
			{
				root: outDirRoot(projectDir, "dist"),
				verdicts: [
					{
						path: stalePath,
						reason: "awaiting confirmation",
						retryAt: CYCLE_MS + 2000,
						type: "heldBack",
					},
				],
			},
		]);
		expect(pendingRemovals).toStrictEqual(
			new Map([
				[
					stalePath,
					{ firstPlannedAt: CYCLE_MS, mtimeMs: OLD_MTIME_MS, size: 5 },
				],
			]),
		);
	});

	it("removes a file once a later plan is at least the delay after the first", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const pendingRemovals = new Map<string, PendingRemoval>();

		applyWatch(projectDir, { cycleStartedAt: CYCLE_MS, pendingRemovals });
		const result = applyWatch(projectDir, {
			cycleStartedAt: CYCLE_MS + 2000,
			pendingRemovals,
		});

		expect(fs.existsSync(stalePath)).toBe(false);
		expect(result).toStrictEqual([
			{
				root: outDirRoot(projectDir, "dist"),
				verdicts: [{ path: stalePath, type: "removeFile" }],
			},
		]);
		expect(pendingRemovals.size).toBe(0);
	});

	it("keeps a file when a later plan is less than the delay after the first", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const pendingRemovals = new Map<string, PendingRemoval>();

		applyWatch(projectDir, { cycleStartedAt: CYCLE_MS, pendingRemovals });
		const result = applyWatch(projectDir, {
			cycleStartedAt: CYCLE_MS + 1999,
			pendingRemovals,
		});

		expect(fs.existsSync(stalePath)).toBe(true);
		expect(result[0]?.verdicts).toStrictEqual([
			{
				path: stalePath,
				reason: "awaiting confirmation",
				retryAt: CYCLE_MS + 2000,
				type: "heldBack",
			},
		]);
		expect(pendingRemovals.get(stalePath)?.firstPlannedAt).toBe(CYCLE_MS);
	});

	it("restarts the delay when the size changes", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const pendingRemovals = new Map<string, PendingRemoval>();
		applyWatch(projectDir, { cycleStartedAt: CYCLE_MS, pendingRemovals });

		createOldFile(projectDir, "dist/stale.js", "stale!");
		const result = applyWatch(projectDir, {
			cycleStartedAt: CYCLE_MS + 5000,
			pendingRemovals,
		});

		expect(fs.existsSync(stalePath)).toBe(true);
		expect(result[0]?.verdicts).toStrictEqual([
			{
				path: stalePath,
				reason: "awaiting confirmation",
				retryAt: CYCLE_MS + 7000,
				type: "heldBack",
			},
		]);
		expect(pendingRemovals.get(stalePath)).toStrictEqual({
			firstPlannedAt: CYCLE_MS + 5000,
			mtimeMs: OLD_MTIME_MS,
			size: 6,
		});
	});

	it("restarts the delay when the modified time changes", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const pendingRemovals = new Map<string, PendingRemoval>();
		applyWatch(projectDir, { cycleStartedAt: CYCLE_MS, pendingRemovals });

		fs.utimesSync(stalePath, OLD_TIME_S + 1, OLD_TIME_S + 1);
		applyWatch(projectDir, {
			cycleStartedAt: CYCLE_MS + 5000,
			pendingRemovals,
		});

		expect(fs.existsSync(stalePath)).toBe(true);
		expect(pendingRemovals.get(stalePath)).toStrictEqual({
			firstPlannedAt: CYCLE_MS + 5000,
			mtimeMs: OLD_MTIME_MS + 1000,
			size: 5,
		});
	});

	it("drops pending removals that the plan no longer contains", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		createOldFile(projectDir, "dist/stale.js", "stale");
		const gonePath = path.join(projectDir, "dist/gone.js");
		const pendingRemovals = new Map<string, PendingRemoval>([
			[gonePath, { firstPlannedAt: 1, mtimeMs: 2, size: 3 }],
		]);

		applyWatch(projectDir, { cycleStartedAt: CYCLE_MS, pendingRemovals });

		expect([...pendingRemovals.keys()]).toStrictEqual([
			path.join(projectDir, "dist/stale.js"),
		]);
	});

	it("skips a confirmed file modified near the cycle start", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const pendingRemovals = new Map<string, PendingRemoval>([
			[
				stalePath,
				{
					firstPlannedAt: OLD_MTIME_MS - 10_000,
					mtimeMs: OLD_MTIME_MS,
					size: 5,
				},
			],
		]);

		const result = applyWatch(projectDir, {
			cycleStartedAt: OLD_MTIME_MS + 500,
			pendingRemovals,
		});

		expect(fs.existsSync(stalePath)).toBe(true);
		expect(result[0]?.verdicts).toStrictEqual([
			{
				path: stalePath,
				reason: "recently modified",
				retryAt: OLD_MTIME_MS + 1001,
				type: "heldBack",
			},
		]);
	});

	it("skips a confirmed file modified exactly the margin before the cycle start", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const pendingRemovals = new Map<string, PendingRemoval>([
			[
				stalePath,
				{
					firstPlannedAt: OLD_MTIME_MS - 10_000,
					mtimeMs: OLD_MTIME_MS,
					size: 5,
				},
			],
		]);

		const result = applyWatch(projectDir, {
			cycleStartedAt: OLD_MTIME_MS + 1000,
			pendingRemovals,
		});

		expect(fs.existsSync(stalePath)).toBe(true);
		expect(result[0]?.verdicts).toStrictEqual([
			{
				path: stalePath,
				reason: "recently modified",
				retryAt: OLD_MTIME_MS + 1001,
				type: "heldBack",
			},
		]);
	});

	it.for([
		{ name: "within the margin after", offsetMs: 999 },
		// Adding 1000 to a ctime of about 1.7e12 keeps the same float exponent, so the
		// guard's subtraction recovers the ctime exactly.
		{ name: "exactly the margin after", offsetMs: 1000 },
	])(
		"keeps an output whose source candidate changed $name it was first planned",
		({ offsetMs }, { expect, onTestFinished }) => {
			const projectDir = createTempDir(onTestFinished);
			const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
			const candidatePath = path.join(projectDir, "src/stale.ts");
			fs.mkdirSync(path.dirname(candidatePath));
			fs.writeFileSync(candidatePath, "export {};");
			fs.utimesSync(candidatePath, OLD_TIME_S, OLD_TIME_S);
			const { ctimeMs } = fs.lstatSync(candidatePath);
			const pendingRemovals = new Map<string, PendingRemoval>([
				[
					stalePath,
					{
						firstPlannedAt: ctimeMs + offsetMs,
						mtimeMs: OLD_MTIME_MS,
						size: 5,
					},
				],
			]);

			const result = applyWatch(projectDir, {
				cycleStartedAt: CYCLE_MS,
				getSourceCandidatePaths: () => [candidatePath],
				pendingRemovals,
			});

			expect(fs.existsSync(stalePath)).toBe(true);
			expect(result[0]?.verdicts).toStrictEqual([
				{
					path: stalePath,
					reason: "source file changed",
					retryAt: CYCLE_MS + 2000,
					type: "heldBack",
				},
			]);
		},
	);

	it("keeps an output whose source candidate was created after it was first planned", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const candidatePath = path.join(projectDir, "src/stale.ts");
		fs.mkdirSync(path.dirname(candidatePath));
		fs.writeFileSync(candidatePath, "export {};");
		const pendingRemovals = new Map<string, PendingRemoval>([
			[
				stalePath,
				{ firstPlannedAt: OLD_MTIME_MS, mtimeMs: OLD_MTIME_MS, size: 5 },
			],
		]);

		const result = applyWatch(projectDir, {
			cycleStartedAt: CYCLE_MS,
			getSourceCandidatePaths: () => [
				path.join(projectDir, "src/missing.ts"),
				candidatePath,
			],
			pendingRemovals,
		});

		expect(fs.existsSync(stalePath)).toBe(true);
		expect(result[0]?.verdicts).toStrictEqual([
			{
				path: stalePath,
				reason: "source file changed",
				retryAt: CYCLE_MS + 2000,
				type: "heldBack",
			},
		]);
		expect(pendingRemovals.get(stalePath)?.firstPlannedAt).toBe(CYCLE_MS);
	});

	it(
		"keeps an output whose source candidate was renamed into place after it was first planned",
		{ timeout: 10_000 },
		async ({ expect, onTestFinished }) => {
			const projectDir = createTempDir(onTestFinished);
			const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
			const sourceDirPath = path.join(projectDir, "src");
			const previousSourcePath = path.join(sourceDirPath, "previous.ts");
			const candidatePath = path.join(sourceDirPath, "stale.ts");
			fs.mkdirSync(sourceDirPath, { recursive: true });
			fs.writeFileSync(previousSourcePath, "export {};");
			fs.utimesSync(previousSourcePath, OLD_TIME_S, OLD_TIME_S);
			await sleep(WATCH_MTIME_MARGIN_MS * 2 + 100);

			const firstPlannedAt = Date.now();
			const previousSourceCtimeMs = fs.lstatSync(previousSourcePath).ctimeMs;
			fs.renameSync(previousSourcePath, candidatePath);
			const candidateCtimeMs = fs.lstatSync(candidatePath).ctimeMs;
			const { mtimeMs, size } = fs.lstatSync(stalePath);
			const pendingRemovals = new Map<string, PendingRemoval>([
				[stalePath, { firstPlannedAt, mtimeMs, size }],
			]);

			expect(previousSourceCtimeMs).toBeLessThan(
				firstPlannedAt - WATCH_MTIME_MARGIN_MS,
			);
			expect(candidateCtimeMs).toBeGreaterThanOrEqual(
				firstPlannedAt - WATCH_MTIME_MARGIN_MS,
			);

			const cycleStartedAt = firstPlannedAt + WATCH_CONFIRM_DELAY_MS;
			const result = applyWatch(projectDir, {
				cycleStartedAt,
				getSourceCandidatePaths: () => [candidatePath],
				pendingRemovals,
			});

			expect(fs.existsSync(stalePath)).toBe(true);
			expect(result[0]?.verdicts).toStrictEqual([
				{
					path: stalePath,
					reason: "source file changed",
					retryAt: cycleStartedAt + WATCH_CONFIRM_DELAY_MS,
					type: "heldBack",
				},
			]);
		},
	);

	it("removes an output whose source candidate is unchanged since before it was first planned", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const candidatePath = path.join(projectDir, "src/stale.ts");
		fs.mkdirSync(path.dirname(candidatePath));
		fs.writeFileSync(candidatePath, "export {};");
		const pendingRemovals = new Map<string, PendingRemoval>([
			[
				stalePath,
				{
					firstPlannedAt: CYCLE_MS - 100_000_000,
					mtimeMs: OLD_MTIME_MS,
					size: 5,
				},
			],
		]);

		applyWatch(projectDir, {
			cycleStartedAt: CYCLE_MS,
			getSourceCandidatePaths: () => [candidatePath],
			pendingRemovals,
		});

		expect(fs.existsSync(stalePath)).toBe(false);
	});

	it("keeps an output for an edited outside file only until it stays unchanged for the delay", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const candidatePath = path.join(projectDir, "src/stale.test.ts");
		fs.mkdirSync(path.dirname(candidatePath));
		fs.writeFileSync(candidatePath, "export {};");
		const pendingRemovals = new Map<string, PendingRemoval>([
			[
				stalePath,
				{ firstPlannedAt: OLD_MTIME_MS, mtimeMs: OLD_MTIME_MS, size: 5 },
			],
		]);
		const getSourceCandidatePaths = () => [candidatePath];

		applyWatch(projectDir, {
			cycleStartedAt: CYCLE_MS,
			getSourceCandidatePaths,
			pendingRemovals,
		});

		expect(fs.existsSync(stalePath)).toBe(true);

		applyWatch(projectDir, {
			cycleStartedAt: CYCLE_MS + 2000,
			getSourceCandidatePaths,
			pendingRemovals,
		});

		expect(fs.existsSync(stalePath)).toBe(false);
	});

	it("keeps planned ancestor directories of a held-back file", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/a/stale.js", "stale");
		const dirPath = path.join(projectDir, "dist/a");

		const result = applyWatch(projectDir, {
			cycleStartedAt: CYCLE_MS,
			pendingRemovals: new Map(),
		});

		expect(result[0]?.verdicts).toStrictEqual([
			{
				path: stalePath,
				reason: "awaiting confirmation",
				retryAt: CYCLE_MS + 2000,
				type: "heldBack",
			},
			{ path: dirPath, reason: "directory not empty", type: "skipped" },
		]);
		expect(fs.existsSync(stalePath)).toBe(true);
	});

	it("keeps a directory between declarationDir and a nested outDir that is kept", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/a/js/stale.js", "stale");
		const betweenDir = path.join(projectDir, "dist/a");
		const pendingRemovals = new Map<string, PendingRemoval>([
			[
				stalePath,
				{ firstPlannedAt: OLD_MTIME_MS, mtimeMs: OLD_MTIME_MS, size: 5 },
			],
		]);

		const result = applyWatch(
			projectDir,
			{ cycleStartedAt: CYCLE_MS, pendingRemovals },
			{ declarationDir: "dist", outDir: "dist/a/js" },
		);

		expect(result.map(({ verdicts }) => verdicts)).toStrictEqual([
			[{ path: stalePath, type: "removeFile" }],
			[{ path: betweenDir, reason: "directory not empty", type: "skipped" }],
		]);
		expect(fs.existsSync(path.join(projectDir, "dist/a/js"))).toBe(true);
	});

	it("keeps a directory above a file held back in a nested outDir", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/a/js/stale.js", "stale");
		const betweenDir = path.join(projectDir, "dist/a");

		const result = applyWatch(
			projectDir,
			{ cycleStartedAt: CYCLE_MS, pendingRemovals: new Map() },
			{ declarationDir: "dist", outDir: "dist/a/js" },
		);

		expect(result[1]?.verdicts).toStrictEqual([
			{ path: betweenDir, reason: "directory not empty", type: "skipped" },
		]);
		expect(fs.existsSync(stalePath)).toBe(true);
	});

	it("never removes an empty cleanup root in watch mode", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const rootPath = path.join(projectDir, "dist");
		fs.mkdirSync(rootPath);

		const result = applyWatch(projectDir, {
			cycleStartedAt: CYCLE_MS,
			pendingRemovals: new Map(),
		});

		expect(result).toStrictEqual([
			{ root: outDirRoot(projectDir, "dist"), verdicts: [] },
		]);
		expect(fs.existsSync(rootPath)).toBe(true);
	});

	it("still removes an empty cleanup root in a one-shot run", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const rootPath = path.join(projectDir, "dist");
		fs.mkdirSync(rootPath);

		applyCleanup(planFor(projectDir, { outDir: "dist" }), {
			dry: false,
			watch: undefined,
		});

		expect(fs.existsSync(rootPath)).toBe(false);
	});

	it("requires confirmation before removing an empty directory", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const emptyDirPath = path.join(projectDir, "dist/empty");
		fs.mkdirSync(emptyDirPath, { recursive: true });
		fs.utimesSync(emptyDirPath, OLD_TIME_S, OLD_TIME_S);
		const pendingRemovals = new Map<string, PendingRemoval>();

		const first = applyWatch(projectDir, {
			cycleStartedAt: CYCLE_MS,
			pendingRemovals,
		});

		expect(first[0]?.verdicts).toStrictEqual([
			{
				path: emptyDirPath,
				reason: "awaiting confirmation",
				retryAt: CYCLE_MS + 2000,
				type: "heldBack",
			},
		]);
		expect(fs.existsSync(emptyDirPath)).toBe(true);

		const second = applyWatch(projectDir, {
			cycleStartedAt: CYCLE_MS + 2000,
			pendingRemovals,
		});

		expect(second[0]?.verdicts).toStrictEqual([
			{ path: emptyDirPath, type: "removeDir" },
		]);
		expect(fs.existsSync(emptyDirPath)).toBe(false);
	});

	it("changes nothing in a dry run, including the pending removals", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const plan = planFor(projectDir, { outDir: "dist" });
		const pendingRemovals = new Map<string, PendingRemoval>();

		expect(
			applyCleanup(plan, {
				dry: true,
				watch: {
					cycleStartedAt: CYCLE_MS,
					getSourceCandidatePaths: () => [],
					pendingRemovals,
					useCaseSensitiveFileNames: true,
				},
			}),
		).toStrictEqual(plan);
		expect(pendingRemovals.size).toBe(0);
		expect(fs.existsSync(stalePath)).toBe(true);
	});
});

function applyWatch(
	projectDir: string,
	watch: Partial<WatchCleanupOptions> &
		Pick<WatchCleanupOptions, "cycleStartedAt" | "pendingRemovals">,
	dirs: { declarationDir?: string; outDir: string } = { outDir: "dist" },
) {
	return applyCleanup(planFor(projectDir, dirs), {
		dry: false,
		watch: {
			getSourceCandidatePaths: () => [],
			useCaseSensitiveFileNames: true,
			...watch,
		},
	});
}

function createOldFile(
	projectDir: string,
	relativePath: string,
	content: string,
): string {
	const filePath = path.join(projectDir, relativePath);
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, content);
	fs.utimesSync(filePath, OLD_TIME_S, OLD_TIME_S);
	return filePath;
}

function createProject(
	projectDir: string,
	dirs: { declarationDir?: string; outDir: string },
): Parameters<typeof createCleanupPlan>[0] &
	Parameters<typeof resolveCleanupRoots>[0] {
	return {
		declarationDir:
			dirs.declarationDir === undefined
				? undefined
				: path.resolve(projectDir, dirs.declarationDir),
		outDir: path.resolve(projectDir, dirs.outDir),
		outputPaths: new Set<string>(),
		sourceFileNames: [],
		useCaseSensitiveFileNames: true,
	};
}

function createTempDir(onTestFinished: (cleanup: () => void) => void): string {
	const projectDir = realpath(
		fs.mkdtempSync(path.join(os.tmpdir(), "tsc-after-")),
	);
	onTestFinished(() => {
		fs.rmSync(projectDir, { force: true, recursive: true });
	});
	return projectDir;
}

function outDirRoot(projectDir: string, relativePath: string): CleanupRoot {
	return {
		name: "outDir",
		path: path.join(projectDir, relativePath),
		relativePath,
	};
}

function planFor(
	projectDir: string,
	dirs: { declarationDir?: string; outDir: string },
) {
	const project = createProject(projectDir, dirs);
	return createCleanupPlan(
		project,
		resolveCleanupRoots(project, projectDir),
		[],
	);
}
