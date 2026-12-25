import assert from "node:assert/strict";
import { watch } from "node:fs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const WATCH_TIMEOUT_MS = 5_000;
const NON_RECURSIVE_WATCH_COUNT = 256;
const C_TIME_RESOLUTION_DELAY_MS = 1_100;
const watchers = new Set();

function watchDirectory(dirPath, recursive) {
	let eventCount = 0;
	const errors = [];
	const watcher = watch(dirPath, { recursive }, () => {
		eventCount += 1;
	});
	watcher.on("error", (error) => errors.push(error.message));
	watchers.add(watcher);

	return {
		eventCount: () => eventCount,
		errors,
		watcher,
	};
}

async function waitForEvent(watchedDir, initialEventCount, description) {
	const deadline = Date.now() + WATCH_TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (watchedDir.eventCount() > initialEventCount) {
			return;
		}
		await delay(10);
	}

	throw new Error(`Timed out waiting for ${description}`);
}

const tempDir = fs.mkdtempSync(
	path.join(os.tmpdir(), "tsc-after-watch-prototype-"),
);
let report;

try {
	console.log("Probe: recursive nested write");
	const recursiveRoot = path.join(tempDir, "recursive");
	fs.mkdirSync(recursiveRoot);
	const recursiveWatch = watchDirectory(recursiveRoot, true);
	const nestedDir = path.join(recursiveRoot, "one", "two");
	fs.mkdirSync(nestedDir, { recursive: true });
	const nestedFile = path.join(nestedDir, "source.ts");
	let eventCount = recursiveWatch.eventCount();
	fs.writeFileSync(nestedFile, "export {};\n");
	await waitForEvent(
		recursiveWatch,
		eventCount,
		"a nested recursive-watch write",
	);

	console.log("Probe: atomic replacement");
	eventCount = recursiveWatch.eventCount();
	const atomicFile = `${nestedFile}.tmp`;
	fs.writeFileSync(atomicFile, "export const value = 1;\n");
	fs.renameSync(atomicFile, nestedFile);
	await waitForEvent(recursiveWatch, eventCount, "an atomic replacement");

	console.log("Probe: deleted and recreated watched directory");
	const recoverRoot = path.join(tempDir, "recover");
	fs.mkdirSync(path.join(recoverRoot, "nested"), { recursive: true });
	const parentWatch = watchDirectory(tempDir, false);
	const oldRecursiveWatch = watchDirectory(recoverRoot, true);
	eventCount = parentWatch.eventCount();
	fs.rmSync(recoverRoot, { recursive: true });
	await waitForEvent(
		parentWatch,
		eventCount,
		"the watched directory being deleted",
	);

	eventCount = parentWatch.eventCount();
	fs.mkdirSync(path.join(recoverRoot, "nested"), { recursive: true });
	await waitForEvent(
		parentWatch,
		eventCount,
		"the watched directory being recreated",
	);
	oldRecursiveWatch.watcher.close();
	const newRecursiveWatch = watchDirectory(recoverRoot, true);
	eventCount = newRecursiveWatch.eventCount();
	fs.writeFileSync(
		path.join(recoverRoot, "nested", "after-recreate.ts"),
		"export {};\n",
	);
	await waitForEvent(
		newRecursiveWatch,
		eventCount,
		"a write after directory recreation",
	);

	console.log("Probe: many non-recursive watches");
	const manyWatchRoot = path.join(tempDir, "many");
	fs.mkdirSync(manyWatchRoot);
	const manyWatches = [];
	Array.from(
		{ length: NON_RECURSIVE_WATCH_COUNT },
		(_, index) => index,
	).forEach((index) => {
		const dirPath = path.join(manyWatchRoot, `source-${index}`);
		fs.mkdirSync(dirPath);
		manyWatches.push(watchDirectory(dirPath, false));
	});
	const lastWatch = manyWatches.at(-1);
	assert.ok(lastWatch);
	eventCount = lastWatch.eventCount();
	fs.writeFileSync(
		path.join(
			manyWatchRoot,
			`source-${NON_RECURSIVE_WATCH_COUNT - 1}`,
			"source.ts",
		),
		"export {};\n",
	);
	try {
		await waitForEvent(
			lastWatch,
			eventCount,
			"a write under many non-recursive watches",
		);
	} catch (error) {
		const indexes = [
			0,
			Math.floor(NON_RECURSIVE_WATCH_COUNT / 2),
			NON_RECURSIVE_WATCH_COUNT - 1,
		];
		const delayedResults = await Promise.all(
			indexes.map(async (index) => {
				const watchedDir = manyWatches[index];
				const initialEventCount = watchedDir.eventCount();
				fs.writeFileSync(
					path.join(manyWatchRoot, `source-${index}`, "delayed.ts"),
					"export {};\n",
				);
				try {
					await waitForEvent(
						watchedDir,
						initialEventCount,
						`delayed write in source-${index}`,
					);
					return { index, received: true };
				} catch {
					return { index, received: false };
				}
			}),
		);
		console.error(
			JSON.stringify(
				{
					node: process.version,
					uv: process.versions.uv,
					platform: process.platform,
					osRelease: os.release(),
					delayedResults,
					errors: manyWatches.flatMap(({ errors }) => errors),
				},
				null,
				2,
			),
		);
		throw error;
	}
	assert.deepEqual(
		manyWatches.flatMap(({ errors }) => errors),
		[],
	);

	console.log("Probe: ctimeMs changes");
	const ctimeRoot = path.join(tempDir, "ctime");
	fs.mkdirSync(ctimeRoot);
	const ctimeFile = path.join(ctimeRoot, "created.ts");
	const dirCtimeBeforeCreate = fs.statSync(ctimeRoot).ctimeMs;
	await delay(C_TIME_RESOLUTION_DELAY_MS);
	fs.writeFileSync(ctimeFile, "export const value = 1;\n");
	const createCtimeChanged =
		fs.statSync(ctimeRoot).ctimeMs !== dirCtimeBeforeCreate;

	await delay(C_TIME_RESOLUTION_DELAY_MS);
	const dirCtimeBeforeRename = fs.statSync(ctimeRoot).ctimeMs;
	const renamedFile = path.join(ctimeRoot, "renamed.ts");
	fs.renameSync(ctimeFile, renamedFile);
	const renameCtimeChanged =
		fs.statSync(ctimeRoot).ctimeMs !== dirCtimeBeforeRename;

	const ctimeFileDescriptor = fs.openSync(renamedFile, "r+");
	let writeCtimeChanged;
	try {
		await delay(C_TIME_RESOLUTION_DELAY_MS);
		const fileCtimeBeforeWrite = fs.fstatSync(ctimeFileDescriptor).ctimeMs;
		fs.writeFileSync(ctimeFileDescriptor, "export const value = 2;\n");
		writeCtimeChanged =
			fs.fstatSync(ctimeFileDescriptor).ctimeMs !== fileCtimeBeforeWrite;
	} finally {
		fs.closeSync(ctimeFileDescriptor);
	}

	assert.ok(
		createCtimeChanged,
		"creating a file must update its parent directory's ctimeMs",
	);
	assert.ok(
		renameCtimeChanged,
		"renaming a file must update its parent directory's ctimeMs",
	);
	assert.ok(writeCtimeChanged, "writing a file must update its ctimeMs");
	assert.deepEqual(recursiveWatch.errors, []);
	assert.deepEqual(parentWatch.errors, []);
	assert.deepEqual(newRecursiveWatch.errors, []);

	report = {
		node: process.version,
		platform: process.platform,
		recursiveNestedWrite: true,
		atomicReplacement: true,
		deletedAndRecreatedDirectory: true,
		nonRecursiveWatchCount: NON_RECURSIVE_WATCH_COUNT,
		ctimeMs: {
			createParentDirectory: createCtimeChanged,
			renameParentDirectory: renameCtimeChanged,
			writeFile: writeCtimeChanged,
		},
		watchersClosed: true,
	};
} finally {
	watchers.forEach((watcher) => watcher.close());
	fs.rmSync(tempDir, { recursive: true, force: true });
}

console.log(JSON.stringify(report, null, 2));
