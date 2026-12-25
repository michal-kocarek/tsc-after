import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const TIMEOUT_MS = 15_000;
const WATCH_COUNT = 256;
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const modulePath = path.join(
	scriptDir,
	"chokidar-probe",
	"node_modules",
	"chokidar",
	"index.js",
);
assert.equal(process.env.CHOKIDAR_USEPOLLING, undefined);
assert.equal(process.env.CHOKIDAR_INTERVAL, undefined);
const { version } = JSON.parse(
	fs.readFileSync(path.join(path.dirname(modulePath), "package.json"), "utf8"),
);
assert.equal(version, "6.0.1");
const { watch } = await import(pathToFileURL(modulePath).href);

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tsc-after-chokidar-"));
const results = {};
const failures = [];

async function waitFor(predicate, description) {
	const deadline = Date.now() + TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (predicate()) {
			return;
		}
		await delay(10);
	}
	throw new Error(`Timed out waiting for ${description}`);
}

function createCycleQueue() {
	let ready = false;
	let running = false;
	let pending = false;
	let uncertain = true;
	let cycles = 0;
	const startCycle = () => {
		running = true;
		cycles++;
	};

	return {
		get canClean() {
			return ready && !running && !pending && !uncertain;
		},
		get cycleCount() {
			return cycles;
		},
		get isPending() {
			return pending;
		},
		get isRunning() {
			return running;
		},
		completeInitialScan(changed) {
			ready = true;
			pending ||= changed;
			if (pending) {
				pending = false;
				startCycle();
			} else {
				uncertain = false;
			}
		},
		finishCycle() {
			assert.ok(running);
			running = false;
			if (pending) {
				pending = false;
				startCycle();
			} else {
				uncertain = false;
			}
		},
		observeChange() {
			uncertain = true;
			if (!ready || running) {
				pending = true;
			} else {
				startCycle();
			}
		},
	};
}

function createWatcher(paths, options, onEvent = () => {}) {
	const events = [];
	const errors = [];
	const watcher = watch(paths, { ignoreInitial: true, ...options });
	watcher.on("all", (event, filePath) => {
		const change = { event, path: path.resolve(filePath) };
		events.push(change);
		onEvent(change);
	});
	watcher.on("error", (error) => {
		errors.push(error.message);
		console.error("Watcher error:", error);
	});
	const ready = new Promise((resolve, reject) => {
		const timer = setTimeout(
			() => reject(new Error("Timed out waiting for watcher readiness")),
			TIMEOUT_MS,
		);
		watcher.once("ready", () => {
			clearTimeout(timer);
			resolve();
		});
	});
	return { errors, events, ready, watcher };
}

async function withWatcher(paths, options, probe) {
	const state = createWatcher(paths, options);
	try {
		await probe(state);
		assert.deepEqual(state.errors, []);
	} finally {
		await state.watcher.close();
	}
}

function sawEvent(events, filePath, types, from = 0) {
	return events
		.slice(from)
		.some(
			(event) =>
				types.includes(event.event) && event.path === path.resolve(filePath),
		);
}

function watchedFiles(watcher) {
	return Object.entries(watcher.getWatched()).flatMap(([dirPath, names]) =>
		names
			.map((name) => path.join(dirPath, name))
			.filter(
				(filePath) => fs.existsSync(filePath) && fs.statSync(filePath).isFile(),
			),
	);
}

async function runCase(name, probe) {
	console.log(`Probe: ${name} (auto)`);
	try {
		results[name] = await probe();
	} catch (error) {
		failures.push({ name, error: String(error) });
		console.error(error);
	}
}

try {
	await runCase("recursive write and atomic replacement", async () => {
		const root = path.join(tempDir, "recursive");
		const nested = path.join(root, "one", "two");
		fs.mkdirSync(nested, { recursive: true });
		const source = path.join(nested, "source.ts");
		await withWatcher(root, {}, async ({ events, ready }) => {
			await ready;
			fs.writeFileSync(source, "export const value = 1;\n");
			await waitFor(
				() => sawEvent(events, source, ["add"]),
				"nested file creation",
			);
			const eventCount = events.length;
			const replacement = `${source}.tmp`;
			fs.writeFileSync(replacement, "export const value = 2;\n");
			fs.renameSync(replacement, source);
			await waitFor(
				() => sawEvent(events, source, ["add", "change"], eventCount),
				"atomic replacement of the watched file",
			);
		});
		return true;
	});

	await runCase("deleted and recreated directory", async () => {
		const parent = path.join(tempDir, "recover");
		const root = path.join(parent, "watched");
		const nested = path.join(root, "nested");
		fs.mkdirSync(nested, { recursive: true });
		await withWatcher(parent, {}, async ({ events, ready }) => {
			await ready;
			fs.rmSync(root, { recursive: true });
			await waitFor(
				() => sawEvent(events, root, ["unlinkDir"]),
				"directory deletion",
			);
			const eventCount = events.length;
			fs.mkdirSync(nested, { recursive: true });
			const source = path.join(nested, "after-recreate.ts");
			fs.writeFileSync(source, "export {};\n");
			await waitFor(
				() => sawEvent(events, root, ["addDir"], eventCount),
				"directory recreation",
			);
			await waitFor(
				() => sawEvent(events, source, ["add", "change"], eventCount),
				"a write immediately after directory recreation",
			);
		});
		return true;
	});

	await runCase("256 non-recursive watches", async () => {
		const root = path.join(tempDir, "many");
		const dirs = Array.from({ length: WATCH_COUNT }, (_, index) => {
			const dir = path.join(root, `source-${index}`);
			fs.mkdirSync(dir, { recursive: true });
			return dir;
		});
		const indexes = [0, Math.floor(WATCH_COUNT / 2), WATCH_COUNT - 1];
		const startupFile = path.join(dirs[WATCH_COUNT - 1], "before-ready.ts");
		let startupObserved;
		let startupInScan;
		const queue = createCycleQueue();
		const state = createWatcher(dirs, { depth: 0 }, () =>
			queue.observeChange(),
		);
		try {
			fs.writeFileSync(startupFile, "export {};\n");
			await state.ready;
			startupObserved = sawEvent(state.events, startupFile, ["add", "change"]);
			const eventCount = state.events.length;
			const files = indexes.map((index) =>
				path.join(dirs[index], "after-ready.ts"),
			);
			startupInScan = watchedFiles(state.watcher).includes(startupFile);
			assert.equal(startupInScan, true);
			queue.completeInitialScan(startupInScan);
			assert.equal(queue.canClean, false);
			files.forEach((file) => fs.writeFileSync(file, "export {};\n"));
			await waitFor(
				() =>
					files.every((file) =>
						sawEvent(state.events, file, ["add", "change"], eventCount),
					),
				"post-ready writes in the first, middle, and last watched directories",
			);
			await delay(100);
			while (queue.isRunning) {
				queue.finishCycle();
			}
			assert.equal(queue.canClean, true);
			assert.deepEqual(state.errors, []);
		} finally {
			await state.watcher.close();
		}
		return {
			count: WATCH_COUNT,
			checkedIndexes: indexes,
			preReadyEventObserved: startupObserved,
			preReadyFileInScan: startupInScan,
			startupReconciliationCycles: queue.cycleCount,
			cleanupAllowedAfterReconciliation: queue.canClean,
		};
	});

	await runCase("changes during a cycle remain pending", async () => {
		const root = path.join(tempDir, "pending");
		fs.mkdirSync(root, { recursive: true });
		const queue = createCycleQueue();
		const state = createWatcher(root, {}, () => queue.observeChange());
		try {
			await state.ready;
			queue.completeInitialScan(false);
			const first = path.join(root, "first.ts");
			fs.writeFileSync(first, "export {};\n");
			await waitFor(() => queue.isRunning, "the first cycle to start");
			const second = path.join(root, "second.ts");
			fs.writeFileSync(second, "export {};\n");
			await waitFor(
				() => queue.isPending,
				"a pending cycle for the in-cycle change",
			);
			assert.equal(queue.canClean, false);
			queue.finishCycle();
			assert.equal(queue.cycleCount, 2);
			assert.equal(queue.isRunning, true);
			assert.equal(queue.canClean, false);
			queue.finishCycle();
			assert.equal(queue.canClean, true);
			assert.deepEqual(state.errors, []);
			return {
				cycles: queue.cycleCount,
				cleanupAllowedAfterCycles: queue.canClean,
			};
		} finally {
			await state.watcher.close();
		}
	});

	await runCase(
		"replacement watches overlap before closing old watches",
		async () => {
			const root = path.join(tempDir, "replacement");
			const oldDir = path.join(root, "old");
			const newDir = path.join(root, "new");
			fs.mkdirSync(oldDir, { recursive: true });
			fs.mkdirSync(newDir, { recursive: true });
			const oldState = createWatcher(oldDir, {});
			let oldClosed = false;
			let replacement;
			try {
				await oldState.ready;
				replacement = createWatcher([oldDir, newDir], {});
				await replacement.ready;
				const duringReplacement = path.join(newDir, "during-replacement.ts");
				fs.writeFileSync(duringReplacement, "export {};\n");
				await waitFor(
					() =>
						sawEvent(replacement.events, duringReplacement, ["add", "change"]),
					"a change while old and replacement watches overlap",
				);
				assert.equal(oldClosed, false);
				await oldState.watcher.close();
				oldClosed = true;
				const afterReplacement = [
					path.join(oldDir, "after-replacement.ts"),
					path.join(newDir, "after-replacement.ts"),
				];
				afterReplacement.forEach((file) =>
					fs.writeFileSync(file, "export {};\n"),
				);
				await waitFor(
					() =>
						afterReplacement.every((file) =>
							sawEvent(replacement.events, file, ["add", "change"]),
						),
					"changes after the old watcher closes",
				);
				assert.deepEqual(oldState.errors, []);
				assert.deepEqual(replacement.errors, []);
				return {
					oldClosedBeforeReplacementReady: false,
					replacementCoversBothPaths: true,
				};
			} finally {
				if (!oldClosed) {
					await oldState.watcher.close();
				}
				if (replacement) {
					await replacement.watcher.close();
				}
			}
		},
	);
} finally {
	fs.rmSync(tempDir, { recursive: true, force: true });
}

console.log(
	JSON.stringify(
		{
			chokidar: version,
			node: process.version,
			uv: process.versions.uv,
			platform: process.platform,
			osRelease: os.release(),
			backend: "auto",
			results,
			failures,
		},
		null,
		2,
	),
);
if (failures.length > 0) {
	process.exitCode = 1;
}
