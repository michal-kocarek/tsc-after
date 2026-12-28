import type { watch as chokidarWatch } from "chokidar";
import type { TestContext } from "vitest";

import { FSWatcher } from "chokidar";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, it, vi } from "vitest";

import type { WatchTarget } from "../watch.ts";

import {
	createWatches,
	createWatchLifecycle,
	replaceWatches,
} from "../watch.ts";

const mockedWatch = vi.hoisted(() => vi.fn<typeof chokidarWatch>());
const watchers: TestWatcher[] = [];
const closeOperations: (() => Promise<void>)[] = [];
const readyOperations: ((watcher: TestWatcher) => void)[] = [];

vi.mock(import("chokidar"), async (importOriginal) => ({
	...(await importOriginal()),
	watch: mockedWatch,
}));

function setUpWatchers(): void {
	watchers.length = 0;
	closeOperations.length = 0;
	readyOperations.length = 0;
	mockedWatch.mockImplementation((paths) => {
		const close = closeOperations[watchers.length] ?? (() => Promise.resolve());
		const watcher = new TestWatcher(
			typeof paths === "string" ? [paths] : [...paths],
			close,
		);
		watchers.push(watcher);
		return watcher;
	});
}

describe(createWatchLifecycle, { concurrent: false }, () => {
	beforeEach(setUpWatchers);

	it("uses fallback targets only when no watches exist", async ({
		expect,
		onTestFinished,
	}) => {
		const dir = createTempDir(onTestFinished);
		const lifecycle = createWatchLifecycle({
			onChange: () => undefined,
			onError: () => undefined,
		});
		const fallbackTargets = vi.fn<() => readonly WatchTarget[]>(() => [
			{ path: dir, recursive: true },
		]);
		onTestFinished(() => lifecycle.close());

		await lifecycle.recover(fallbackTargets);

		expect(fallbackTargets).toHaveBeenCalledExactlyOnceWith();
		expect(watchers).toHaveLength(1);
	});

	it("reuses current targets after a cycle fails", async ({
		expect,
		onTestFinished,
	}) => {
		const currentDir = createTempDir(onTestFinished);
		const fallbackDir = createTempDir(onTestFinished);
		const lifecycle = createWatchLifecycle({
			onChange: () => undefined,
			onError: () => undefined,
		});
		const fallbackTargets = vi.fn<() => readonly WatchTarget[]>(() => [
			{ path: fallbackDir, recursive: true },
		]);
		onTestFinished(() => lifecycle.close());

		await lifecycle.install([{ path: currentDir, recursive: true }]);
		await lifecycle.recover(fallbackTargets);

		expect(fallbackTargets).not.toHaveBeenCalled();
		expect(watchers).toHaveLength(1);
	});

	it("rebuilds failed watches using their existing targets", async ({
		expect,
		onTestFinished,
	}) => {
		const currentDir = createTempDir(onTestFinished);
		const fallbackDir = createTempDir(onTestFinished);
		const onError = vi.fn<(error: unknown) => void>();
		const lifecycle = createWatchLifecycle({
			onChange: () => undefined,
			onError,
		});
		const fallbackTargets = vi.fn<() => readonly WatchTarget[]>(() => [
			{ path: fallbackDir, recursive: true },
		]);
		onTestFinished(() => lifecycle.close());

		await lifecycle.install([{ path: currentDir, recursive: true }]);
		const failedWatcher = requireWatcher(
			watchers[0],
			"Expected a watcher to be installed.",
		);
		const error = new Error("watcher failed");
		failedWatcher.emit("error", error);

		await lifecycle.recover(fallbackTargets);

		expect(onError).toHaveBeenCalledExactlyOnceWith(error);
		expect(fallbackTargets).not.toHaveBeenCalled();
		expect(watchers).toHaveLength(2);
		expect(failedWatcher.closeStarted).toBe(true);
	});

	it("retains errors reported during a replacement", async ({
		expect,
		onTestFinished,
	}) => {
		const currentDir = createTempDir(onTestFinished);
		const replacementDir = createTempDir(onTestFinished);
		const fallbackDir = createTempDir(onTestFinished);
		const lifecycle = createWatchLifecycle({
			onChange: () => undefined,
			onError: () => undefined,
		});
		const fallbackTargets = vi.fn<() => readonly WatchTarget[]>(() => [
			{ path: fallbackDir, recursive: true },
		]);
		let replacementWatcherToReady: TestWatcher | undefined;
		onTestFinished(() => lifecycle.close());

		await lifecycle.install([{ path: currentDir, recursive: true }]);
		readyOperations.push((watcher) => {
			replacementWatcherToReady = watcher;
		});
		const replacing = lifecycle.install([
			{ path: replacementDir, recursive: true },
		]);
		await vi.waitFor(() => {
			expect(replacementWatcherToReady).toBeDefined();
		});
		const replacementWatcher = requireWatcher(
			replacementWatcherToReady,
			"Expected replacement watches to start.",
		);
		replacementWatcher.emit("error", new Error("replacement failed"));
		replacementWatcher.emit("ready");
		await replacing;

		await lifecycle.recover(fallbackTargets);

		expect(fallbackTargets).not.toHaveBeenCalled();
		expect(watchers).toHaveLength(3);
		expect(watchers[1]?.closeStarted).toBe(true);
	});
});

describe(createWatches, { concurrent: false }, () => {
	beforeEach(setUpWatchers);

	it("waits for every watcher before reporting a failure from the second close", async ({
		expect,
		onTestFinished,
	}) => {
		const dir = createTempDir(onTestFinished);
		const firstClose = createDeferred();
		const secondClose = createDeferred();
		const error = new Error("second close failed");
		closeOperations.push(
			() => firstClose.promise,
			() => secondClose.promise,
		);

		const watches = await createWatches(
			[
				{ path: dir, recursive: true },
				{ path: dir, recursive: false },
			],
			{ onChange: () => undefined, onError: () => undefined },
		);
		const closing = watches.close();
		const result = closing.then(
			() => ({ status: "resolved" as const }),
			(reason: unknown) => ({ reason, status: "rejected" as const }),
		);

		secondClose.reject(error);
		await new Promise<void>((resolve) => setImmediate(resolve));
		const settledBeforeFirstClose = await Promise.race([
			result.then(() => true),
			Promise.resolve(false),
		]);
		firstClose.resolve();

		await expect(result).resolves.toStrictEqual({
			reason: error,
			status: "rejected",
		});
		expect(settledBeforeFirstClose).toBe(false);
		expect(watchers.every(({ closeStarted }) => closeStarted)).toBe(true);
	});
});

describe(replaceWatches, { concurrent: false }, () => {
	beforeEach(setUpWatchers);

	it("closes replacement watchers when closing the current watchers fails", async ({
		expect,
		onTestFinished,
	}) => {
		const oldDir = createTempDir(onTestFinished);
		const newDir = createTempDir(onTestFinished);
		const error = new Error("current close failed");
		closeOperations.push(
			() => Promise.reject(error),
			() => Promise.resolve(),
		);
		const handlers = { onChange: () => undefined, onError: () => undefined };
		const current = await createWatches(
			[
				{ path: oldDir, recursive: true },
				{ path: oldDir, recursive: false },
			],
			handlers,
		);

		await expect(
			replaceWatches(
				current,
				[
					{ path: newDir, recursive: true },
					{ path: newDir, recursive: false },
				],
				handlers,
			),
		).rejects.toBe(error);

		expect(watchers.slice(2).every(({ closeStarted }) => closeStarted)).toBe(
			true,
		);
	});
});

class TestWatcher extends FSWatcher {
	closeStarted = false;
	private readonly closeOperation: () => Promise<void>;
	private readonly paths: string[];

	constructor(paths: string[], close: () => Promise<void>) {
		super();
		this.paths = paths;
		this.closeOperation = close;
		const readyOperation = readyOperations.shift();
		if (readyOperation === undefined) {
			queueMicrotask(() => this.emit("ready"));
		} else {
			readyOperation(this);
		}
	}

	override close(): Promise<void> {
		this.closeStarted = true;
		return this.closeOperation();
	}

	override getWatched(): Record<string, string[]> {
		return Object.fromEntries(this.paths.map((dirPath) => [dirPath, []]));
	}
}

function createDeferred() {
	let resolve: () => void = () => undefined;
	let reject: (reason?: unknown) => void = () => undefined;
	const promise = new Promise<void>((resolvePromise, rejectPromise) => {
		resolve = () => {
			resolvePromise();
		};
		reject = rejectPromise;
	});

	return {
		promise,
		reject: (reason: unknown) => {
			reject(reason);
		},
		resolve: () => {
			resolve();
		},
	};
}

function createTempDir(onTestFinished: TestContext["onTestFinished"]): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsc-after-watch-close-"));
	onTestFinished(() => {
		fs.rmSync(dir, { force: true, recursive: true });
	});
	return dir;
}

function requireWatcher(
	watcher: TestWatcher | undefined,
	message: string,
): TestWatcher {
	if (watcher === undefined) {
		throw new Error(message);
	}
	return watcher;
}
