import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const TIMEOUT_MS = 15_000;
const WATCH_COUNT = 256;
const backend = process.argv[2];
const modulePath = process.env.CHOKIDAR_PROBE_MODULE;
assert.ok(backend === "auto" || backend === "polling");
assert.ok(
	modulePath,
	"CHOKIDAR_PROBE_MODULE must point to chokidar's index.js",
);
assert.equal(process.env.CHOKIDAR_USEPOLLING, undefined);
assert.equal(process.env.CHOKIDAR_INTERVAL, undefined);
const { version } = JSON.parse(
	fs.readFileSync(path.join(path.dirname(modulePath), "package.json"), "utf8"),
);
assert.equal(version, "6.0.1");
const { watch } = await import(pathToFileURL(path.resolve(modulePath)).href);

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

async function withWatcher(paths, options, probe) {
	const events = [];
	const errors = [];
	const watcher = watch(paths, { backend, ignoreInitial: true, ...options });
	watcher.on("all", (event, filePath) => {
		events.push({ event, path: path.resolve(filePath) });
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
	try {
		await probe({ events, ready, watcher });
		assert.deepEqual(errors, []);
	} finally {
		await watcher.close();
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

async function runCase(name, probe) {
	console.log(`Probe: ${name} (${backend})`);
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
		await withWatcher(
			dirs,
			{ depth: 0 },
			async ({ events, ready, watcher }) => {
				fs.writeFileSync(startupFile, "export {};\n");
				await ready;
				startupObserved = sawEvent(events, startupFile, ["add", "change"]);
				const eventCount = events.length;
				const files = indexes.map((index) =>
					path.join(dirs[index], "after-ready.ts"),
				);
				files.forEach((file) => fs.writeFileSync(file, "export {};\n"));
				startupInScan =
					watcher
						.getWatched()
						[dirs[WATCH_COUNT - 1]]?.includes(path.basename(startupFile)) ??
					false;
				await waitFor(
					() =>
						files.every((file) =>
							sawEvent(events, file, ["add", "change"], eventCount),
						),
					"post-ready writes in the first, middle, and last watched directories",
				);
			},
		);
		return {
			count: WATCH_COUNT,
			checkedIndexes: indexes,
			preReadyEventObserved: startupObserved,
			preReadyFileInScan: startupInScan,
		};
	});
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
			backend,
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
