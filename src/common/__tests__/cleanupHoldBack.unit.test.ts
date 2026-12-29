import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, it } from "vitest";

import { WatchRemovalSafety } from "../../watch/removalSafety.ts";
import {
	applyCleanup,
	type CleanupRoot,
	planCleanup as createCleanupPlan,
	resolveCleanupRoots,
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
		const safety = new WatchRemovalSafety();

		const result = applyWatch(projectDir, safety, CYCLE_MS);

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
	});

	it("removes a file once a later plan is at least the delay after the first", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const safety = new WatchRemovalSafety();

		applyWatch(projectDir, safety, CYCLE_MS);
		const result = applyWatch(projectDir, safety, CYCLE_MS + 2000);

		expect(fs.existsSync(stalePath)).toBe(false);
		expect(result).toStrictEqual([
			{
				root: outDirRoot(projectDir, "dist"),
				verdicts: [{ path: stalePath, type: "removeFile" }],
			},
		]);
	});

	it("keeps a file when a later plan is less than the delay after the first", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const safety = new WatchRemovalSafety();

		applyWatch(projectDir, safety, CYCLE_MS);
		const result = applyWatch(projectDir, safety, CYCLE_MS + 1999);

		expect(fs.existsSync(stalePath)).toBe(true);
		expect(result[0]?.verdicts).toStrictEqual([
			{
				path: stalePath,
				reason: "awaiting confirmation",
				retryAt: CYCLE_MS + 2000,
				type: "heldBack",
			},
		]);
	});

	it("restarts the delay when the size changes", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const safety = new WatchRemovalSafety();
		applyWatch(projectDir, safety, CYCLE_MS);

		createOldFile(projectDir, "dist/stale.js", "stale!");
		const result = applyWatch(projectDir, safety, CYCLE_MS + 5000);

		expect(fs.existsSync(stalePath)).toBe(true);
		expect(result[0]?.verdicts).toStrictEqual([
			{
				path: stalePath,
				reason: "awaiting confirmation",
				retryAt: CYCLE_MS + 7000,
				type: "heldBack",
			},
		]);
	});

	it("restarts the delay when the modified time changes", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const safety = new WatchRemovalSafety();
		applyWatch(projectDir, safety, CYCLE_MS);

		fs.utimesSync(stalePath, OLD_TIME_S + 1, OLD_TIME_S + 1);
		const result = applyWatch(projectDir, safety, CYCLE_MS + 5000);

		expect(fs.existsSync(stalePath)).toBe(true);
		expect(result[0]?.verdicts).toStrictEqual([
			{
				path: stalePath,
				reason: "awaiting confirmation",
				retryAt: CYCLE_MS + 7000,
				type: "heldBack",
			},
		]);
	});

	it("drops pending removals that the plan no longer contains", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const gonePath = path.join(projectDir, "dist/gone.js");
		createOldFile(projectDir, "dist/gone.js", "gone");
		const safety = new WatchRemovalSafety();

		applyWatch(projectDir, safety, CYCLE_MS);
		fs.unlinkSync(gonePath);
		applyWatch(projectDir, safety, CYCLE_MS + WATCH_CONFIRM_DELAY_MS);
		createOldFile(projectDir, "dist/gone.js", "gone");
		const result = applyWatch(
			projectDir,
			safety,
			CYCLE_MS + WATCH_CONFIRM_DELAY_MS * 2,
		);

		expect(fs.existsSync(stalePath)).toBe(false);
		expect(fs.existsSync(gonePath)).toBe(true);
		expect(result[0]?.verdicts).toStrictEqual([
			{
				path: gonePath,
				reason: "awaiting confirmation",
				retryAt: CYCLE_MS + WATCH_CONFIRM_DELAY_MS * 3,
				type: "heldBack",
			},
		]);
	});

	it("skips a confirmed file modified near the cycle start", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const safety = new WatchRemovalSafety();
		applyWatch(projectDir, safety, OLD_MTIME_MS - 10_000);

		const result = applyWatch(projectDir, safety, OLD_MTIME_MS + 500);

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
		const safety = new WatchRemovalSafety();
		applyWatch(projectDir, safety, OLD_MTIME_MS - 10_000);

		const result = applyWatch(projectDir, safety, OLD_MTIME_MS + 1000);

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
			const safety = new WatchRemovalSafety();
			const firstPlannedAt = ctimeMs + offsetMs;
			applyWatch(projectDir, safety, firstPlannedAt);

			const result = applyWatch(
				projectDir,
				safety,
				firstPlannedAt + WATCH_CONFIRM_DELAY_MS,
			);

			expect(fs.existsSync(stalePath)).toBe(true);
			expect(result[0]?.verdicts).toStrictEqual([
				{
					path: stalePath,
					reason: "source file changed",
					retryAt: firstPlannedAt + WATCH_CONFIRM_DELAY_MS * 2,
					type: "heldBack",
				},
			]);
		},
	);

	it.skipIf(process.platform === "win32")(
		"keeps an output when a source candidate path contains a symbolic-link loop",
		({ expect, onTestFinished }) => {
			const projectDir = createTempDir(onTestFinished);
			const stalePath = createOldFile(
				projectDir,
				"dist/loop/stale.js",
				"stale",
			);
			const safety = new WatchRemovalSafety();
			applyWatch(projectDir, safety, CYCLE_MS);
			fs.mkdirSync(path.join(projectDir, "src"));
			fs.symlinkSync("loop", path.join(projectDir, "src/loop"), "dir");

			const cycleStartedAt = CYCLE_MS + WATCH_CONFIRM_DELAY_MS;
			const result = applyWatch(projectDir, safety, cycleStartedAt);

			expect(fs.existsSync(stalePath)).toBe(true);
			expect(result[0]?.verdicts).toStrictEqual([
				{
					path: stalePath,
					reason: "source file changed",
					retryAt: cycleStartedAt + WATCH_CONFIRM_DELAY_MS,
					type: "heldBack",
				},
				{
					path: path.join(projectDir, "dist/loop"),
					reason: "directory not empty",
					type: "skipped",
				},
			]);

			const repeatedLoopAt = cycleStartedAt + WATCH_CONFIRM_DELAY_MS;
			const repeatedLoopResult = applyWatch(projectDir, safety, repeatedLoopAt);

			expect(fs.existsSync(stalePath)).toBe(true);
			expect(repeatedLoopResult[0]?.verdicts).toStrictEqual([
				{
					path: stalePath,
					reason: "source file changed",
					retryAt: repeatedLoopAt + WATCH_CONFIRM_DELAY_MS,
					type: "heldBack",
				},
				{
					path: path.join(projectDir, "dist/loop"),
					reason: "directory not empty",
					type: "skipped",
				},
			]);

			fs.unlinkSync(path.join(projectDir, "src/loop"));
			applyWatch(projectDir, safety, repeatedLoopAt + WATCH_CONFIRM_DELAY_MS);

			expect(fs.existsSync(stalePath)).toBe(false);
		},
	);

	it("keeps an output whose source candidate was created after it was first planned", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const candidatePath = path.join(projectDir, "src/stale.ts");
		const safety = new WatchRemovalSafety();
		const firstPlannedAt = Date.now();
		applyWatch(projectDir, safety, firstPlannedAt);
		fs.mkdirSync(path.dirname(candidatePath));
		fs.writeFileSync(candidatePath, "export {};");
		const cycleStartedAt = firstPlannedAt + WATCH_CONFIRM_DELAY_MS;

		const result = applyWatch(projectDir, safety, cycleStartedAt);

		expect(fs.existsSync(stalePath)).toBe(true);
		expect(result[0]?.verdicts).toStrictEqual([
			{
				path: stalePath,
				reason: "source file changed",
				retryAt: cycleStartedAt + WATCH_CONFIRM_DELAY_MS,
				type: "heldBack",
			},
		]);
		expect(
			applyWatch(
				projectDir,
				safety,
				cycleStartedAt + WATCH_CONFIRM_DELAY_MS - 1,
			)[0]?.verdicts,
		).toStrictEqual([
			{
				path: stalePath,
				reason: "awaiting confirmation",
				retryAt: cycleStartedAt + WATCH_CONFIRM_DELAY_MS,
				type: "heldBack",
			},
		]);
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
			const safety = new WatchRemovalSafety();
			const firstPlannedAt = Date.now();
			applyWatch(projectDir, safety, firstPlannedAt);

			const previousSourceCtimeMs = fs.lstatSync(previousSourcePath).ctimeMs;
			fs.renameSync(previousSourcePath, candidatePath);
			const candidateCtimeMs = fs.lstatSync(candidatePath).ctimeMs;

			expect(previousSourceCtimeMs).toBeLessThan(
				firstPlannedAt - WATCH_MTIME_MARGIN_MS,
			);
			expect(candidateCtimeMs).toBeGreaterThanOrEqual(
				firstPlannedAt - WATCH_MTIME_MARGIN_MS,
			);

			const cycleStartedAt = firstPlannedAt + WATCH_CONFIRM_DELAY_MS;
			const result = applyWatch(projectDir, safety, cycleStartedAt);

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
		const safety = new WatchRemovalSafety();
		applyWatch(projectDir, safety, CYCLE_MS - WATCH_CONFIRM_DELAY_MS);

		applyWatch(projectDir, safety, CYCLE_MS);

		expect(fs.existsSync(stalePath)).toBe(false);
	});

	it("keeps an output for an edited outside file only until it stays unchanged for the delay", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.test.js", "stale");
		const candidatePath = path.join(projectDir, "src/stale.test.ts");
		fs.mkdirSync(path.dirname(candidatePath));
		fs.writeFileSync(candidatePath, "export {};");
		const safety = new WatchRemovalSafety();

		applyWatch(projectDir, safety, OLD_MTIME_MS - 10_000);
		const changedSource = applyWatch(projectDir, safety, CYCLE_MS);

		expect(fs.existsSync(stalePath)).toBe(true);
		expect(changedSource[0]?.verdicts[0]?.type).toBe("heldBack");

		applyWatch(projectDir, safety, CYCLE_MS + WATCH_CONFIRM_DELAY_MS);

		expect(fs.existsSync(stalePath)).toBe(false);
	});

	it("keeps planned ancestor directories of a held-back file", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/a/stale.js", "stale");
		const dirPath = path.join(projectDir, "dist/a");
		const safety = new WatchRemovalSafety();

		const result = applyWatch(projectDir, safety, CYCLE_MS);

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

	it("retains pending state for a planned ancestor skipped by a held-back file", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const dirPath = path.join(projectDir, "dist/a");
		fs.mkdirSync(dirPath, { recursive: true });
		fs.utimesSync(dirPath, OLD_TIME_S, OLD_TIME_S);
		const safety = new WatchRemovalSafety();
		applyWatch(projectDir, safety, CYCLE_MS);

		const stalePath = createOldFile(projectDir, "dist/a/stale.js", "stale");
		fs.utimesSync(dirPath, OLD_TIME_S, OLD_TIME_S);
		const heldBack = applyWatch(projectDir, safety, CYCLE_MS + 2000);

		expect(heldBack[0]?.verdicts).toStrictEqual([
			{
				path: stalePath,
				reason: "awaiting confirmation",
				retryAt: CYCLE_MS + 4000,
				type: "heldBack",
			},
			{ path: dirPath, reason: "directory not empty", type: "skipped" },
		]);

		fs.unlinkSync(stalePath);
		fs.utimesSync(dirPath, OLD_TIME_S, OLD_TIME_S);
		const removed = applyWatch(projectDir, safety, CYCLE_MS + 4000);

		expect(removed[0]?.verdicts).toStrictEqual([
			{ path: dirPath, type: "removeDir" },
		]);
		expect(fs.existsSync(dirPath)).toBe(false);
	});

	it("keeps a directory between declarationDir and a nested outDir that is kept", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/a/js/stale.js", "stale");
		const betweenDir = path.join(projectDir, "dist/a");
		const safety = new WatchRemovalSafety();
		applyWatch(projectDir, safety, CYCLE_MS, {
			declarationDir: "dist",
			outDir: "dist/a/js",
		});

		const result = applyWatch(
			projectDir,
			safety,
			CYCLE_MS + WATCH_CONFIRM_DELAY_MS,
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
		const safety = new WatchRemovalSafety();

		const result = applyWatch(projectDir, safety, CYCLE_MS, {
			declarationDir: "dist",
			outDir: "dist/a/js",
		});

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
		const safety = new WatchRemovalSafety();

		const result = applyWatch(projectDir, safety, CYCLE_MS);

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
		const safety = new WatchRemovalSafety();

		const first = applyWatch(projectDir, safety, CYCLE_MS);

		expect(first[0]?.verdicts).toStrictEqual([
			{
				path: emptyDirPath,
				reason: "awaiting confirmation",
				retryAt: CYCLE_MS + 2000,
				type: "heldBack",
			},
		]);
		expect(fs.existsSync(emptyDirPath)).toBe(true);

		const second = applyWatch(projectDir, safety, CYCLE_MS + 2000);

		expect(second[0]?.verdicts).toStrictEqual([
			{ path: emptyDirPath, type: "removeDir" },
		]);
		expect(fs.existsSync(emptyDirPath)).toBe(false);
	});

	it("does not start removal confirmation during a dry run", ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = createTempDir(onTestFinished);
		const stalePath = createOldFile(projectDir, "dist/stale.js", "stale");
		const plan = planFor(projectDir, { outDir: "dist" });
		const safety = new WatchRemovalSafety();
		const watch = safety.getCleanupOptions(
			createProject(projectDir, { outDir: "dist" }),
			CYCLE_MS,
		);

		expect(
			applyCleanup(plan, {
				dry: true,
				watch,
			}),
		).toStrictEqual(plan);
		expect(fs.existsSync(stalePath)).toBe(true);
		expect(applyWatch(projectDir, safety, CYCLE_MS)[0]?.verdicts).toStrictEqual(
			[
				{
					path: stalePath,
					reason: "awaiting confirmation",
					retryAt: CYCLE_MS + WATCH_CONFIRM_DELAY_MS,
					type: "heldBack",
				},
			],
		);
	});
});

function applyWatch(
	projectDir: string,
	safety: WatchRemovalSafety,
	cycleStartedAt: number,
	dirs: { declarationDir?: string; outDir: string } = { outDir: "dist" },
) {
	const project = createProject(projectDir, dirs);
	return applyCleanup(planFor(projectDir, dirs), {
		dry: false,
		watch: safety.getCleanupOptions(project, cycleStartedAt),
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
	Parameters<typeof resolveCleanupRoots>[0] &
	Parameters<WatchRemovalSafety["getCleanupOptions"]>[0] {
	return {
		configFilePath: path.join(projectDir, "tsconfig.json"),
		declarationDir:
			dirs.declarationDir === undefined
				? undefined
				: path.resolve(projectDir, dirs.declarationDir),
		outDir: path.resolve(projectDir, dirs.outDir),
		outputPaths: new Set<string>(),
		rootDir: path.join(projectDir, "src"),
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
