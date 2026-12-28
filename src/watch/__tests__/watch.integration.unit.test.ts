import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, vi } from "vitest";

import type { Watches, WatchHandlers } from "../watch.ts";

import { realpath } from "../../common/paths.ts";
import { createWatches, replaceWatches } from "../watch.ts";

const TEST_TIMEOUT_MS = 30_000;
const SETTLE_MS = 500;

describe(createWatches, { concurrent: false }, () => {
	it(
		"reports a file written in a recursive target",
		{ timeout: TEST_TIMEOUT_MS },
		async ({ expect, onTestFinished }) => {
			const dir = createTempDir(onTestFinished);
			const nestedDir = path.join(dir, "nested");
			fs.mkdirSync(nestedDir);
			const { handlers, onChange } = createHandlers();
			const watches = await createWatches(
				[{ path: dir, recursive: true }],
				handlers,
			);
			onTestFinished(() => watches.close());

			fs.writeFileSync(path.join(nestedDir, "a.js"), "1");

			await vi.waitFor(
				() => {
					expect(onChange).toHaveBeenCalledWith();
				},
				{
					timeout: TEST_TIMEOUT_MS,
				},
			);
		},
	);

	it(
		"reports a direct child created in a non-recursive target",
		{ timeout: TEST_TIMEOUT_MS },
		async ({ expect, onTestFinished }) => {
			const dir = createTempDir(onTestFinished);
			const { handlers, onChange } = createHandlers();
			const watches = await createWatches(
				[{ path: dir, recursive: false }],
				handlers,
			);
			onTestFinished(() => watches.close());

			fs.writeFileSync(path.join(dir, "tsconfig.json"), "{}");

			await vi.waitFor(
				() => {
					expect(onChange).toHaveBeenCalledWith();
				},
				{
					timeout: TEST_TIMEOUT_MS,
				},
			);
		},
	);

	it(
		"reports an atomic replace of a file",
		{ timeout: TEST_TIMEOUT_MS },
		async ({ expect, onTestFinished }) => {
			const dir = createTempDir(onTestFinished);
			const filePath = path.join(dir, "tsconfig.json");
			fs.writeFileSync(filePath, "{}");
			const { handlers, onChange } = createHandlers();
			const watches = await createWatches(
				[{ path: dir, recursive: false }],
				handlers,
			);
			onTestFinished(() => watches.close());

			fs.writeFileSync(`${filePath}.tmp`, '{"a":1}');
			fs.renameSync(`${filePath}.tmp`, filePath);

			await vi.waitFor(
				() => {
					expect(onChange).toHaveBeenCalledWith();
				},
				{
					timeout: TEST_TIMEOUT_MS,
				},
			);
		},
	);

	it(
		"reports a change made right after starting, before the watches are awaited",
		{ timeout: TEST_TIMEOUT_MS },
		async ({ expect, onTestFinished }) => {
			const dir = createTempDir(onTestFinished);
			const { handlers, onChange } = createHandlers();
			const pending = createWatches([{ path: dir, recursive: true }], handlers);
			fs.writeFileSync(path.join(dir, "early.js"), "1");
			const watches = await pending;
			onTestFinished(() => watches.close());

			await vi.waitFor(
				() => {
					expect(onChange).toHaveBeenCalledWith();
				},
				{
					timeout: TEST_TIMEOUT_MS,
				},
			);
		},
	);

	it(
		"stops reporting after close, and close can be called twice",
		{ timeout: TEST_TIMEOUT_MS },
		async ({ expect, onTestFinished }) => {
			const dir = createTempDir(onTestFinished);
			const { handlers, onChange } = createHandlers();
			const watches = await createWatches(
				[{ path: dir, recursive: true }],
				handlers,
			);

			await watches.close();
			await watches.close();
			fs.writeFileSync(path.join(dir, "a.js"), "1");
			await sleep(SETTLE_MS);

			expect(onChange).not.toHaveBeenCalled();
		},
	);
});

describe(replaceWatches, { concurrent: false }, () => {
	it(
		"returns the current watches when the targets are equal",
		{ timeout: TEST_TIMEOUT_MS },
		async ({ expect, onTestFinished }) => {
			const dir = createTempDir(onTestFinished);
			const { handlers } = createHandlers();
			const targets = [{ path: dir, recursive: true }];
			const current = await createWatches(targets, handlers);
			onTestFinished(() => current.close());

			await expect(
				replaceWatches(current, [...targets], handlers),
			).resolves.toBe(current);
		},
	);

	it(
		"keeps reporting changes during replacement and closes the old watches afterwards",
		{ timeout: TEST_TIMEOUT_MS },
		async ({ expect, onTestFinished }) => {
			const oldDir = createTempDir(onTestFinished);
			const newDir = createTempDir(onTestFinished);
			const { handlers, onChange } = createHandlers();
			const current = await createWatches(
				[{ path: oldDir, recursive: true }],
				handlers,
			);
			onTestFinished(() => current.close());
			const closeCurrent = vi.spyOn(current, "close");

			const pending = replaceWatches(
				current,
				[{ path: newDir, recursive: true }],
				handlers,
			);

			// The old watch is still open until the replacement is ready.
			expect(closeCurrent).not.toHaveBeenCalled();

			fs.writeFileSync(path.join(oldDir, "during.js"), "1");
			const replacement = await pending;
			onTestFinished(() => replacement.close());

			expect(closeCurrent).toHaveBeenCalledExactlyOnceWith();

			await vi.waitFor(
				() => {
					expect(onChange).toHaveBeenCalledWith();
				},
				{
					timeout: TEST_TIMEOUT_MS,
				},
			);

			onChange.mockClear();
			fs.writeFileSync(path.join(newDir, "after.js"), "1");
			await vi.waitFor(
				() => {
					expect(onChange).toHaveBeenCalledWith();
				},
				{
					timeout: TEST_TIMEOUT_MS,
				},
			);
		},
	);

	it(
		"stops reporting the old directory once replaced",
		{ timeout: TEST_TIMEOUT_MS },
		async ({ expect, onTestFinished }) => {
			const oldDir = createTempDir(onTestFinished);
			const newDir = createTempDir(onTestFinished);
			const { handlers, onChange } = createHandlers();
			const current = await createWatches(
				[{ path: oldDir, recursive: true }],
				handlers,
			);
			const replacement: Watches = await replaceWatches(
				current,
				[{ path: newDir, recursive: true }],
				handlers,
			);
			onTestFinished(() => replacement.close());
			onChange.mockClear();

			fs.writeFileSync(path.join(oldDir, "late.js"), "1");
			await sleep(SETTLE_MS);

			expect(onChange).not.toHaveBeenCalled();
		},
	);
});

function createHandlers() {
	const onChange = vi.fn<WatchHandlers["onChange"]>();
	const onError = vi.fn<WatchHandlers["onError"]>();
	return { handlers: { onChange, onError }, onChange, onError };
}

function createTempDir(onTestFinished: (cleanup: () => void) => void): string {
	const dir = realpath(fs.mkdtempSync(path.join(os.tmpdir(), "tsc-after-")));
	onTestFinished(() => {
		fs.rmSync(dir, { force: true, recursive: true });
	});
	return dir;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
