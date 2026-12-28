import type { watch as chokidarWatch } from "chokidar";
import type { TestContext } from "vitest";

import { FSWatcher } from "chokidar";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, it, vi } from "vitest";

import { createWatches, replaceWatches } from "../watch.ts";

const mockedWatch = vi.hoisted(() => vi.fn<typeof chokidarWatch>());
const watchers: TestWatcher[] = [];
const closeOperations: (() => Promise<void>)[] = [];

vi.mock(import("chokidar"), async (importOriginal) => ({
	...(await importOriginal()),
	watch: mockedWatch,
}));

function setUpWatchers(): void {
	watchers.length = 0;
	closeOperations.length = 0;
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
		queueMicrotask(() => this.emit("ready"));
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
