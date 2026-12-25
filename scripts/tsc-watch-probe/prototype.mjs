import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const SOURCE_COUNT = 256;
const TIMEOUT_MS = 20_000;
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const tsc = path.join(scriptDir, "node_modules", "typescript", "lib", "tsc.js");
const typescript = JSON.parse(
	fs.readFileSync(
		path.join(scriptDir, "node_modules", "typescript", "package.json"),
		"utf8",
	),
);
assert.equal(typescript.version, "6.0.3");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tsc-watch-probe-"));
const hook = path.join(tempDir, "watch-hook.cjs");
fs.writeFileSync(
	hook,
	`const fs = require("node:fs");
const path = require("node:path");
const originalWatch = fs.watch;
const watched = new Set();
let injected = false;
let sourceDirectoryWatches = 0;
fs.watch = function (file, ...args) {
  const watcher = originalWatch.call(this, file, ...args);
  const relative = path.relative(process.env.PROBE_SOURCE_DIR, String(file));
  if (/^source-\\d+[\\\\/]source\\.ts$/.test(relative)) {
    watched.add(relative);
    if (!injected && watched.size === ${SOURCE_COUNT}) {
      injected = true;
      process.stdout.write("\\nPROBE: ${SOURCE_COUNT} source file watches installed\\n");
      process.stdout.write("PROBE: source directory watches before injection: " + sourceDirectoryWatches + "\\n");
      if (process.env.PROBE_PHASE === "startup") {
        const target = process.env.PROBE_TARGET;
        const content = process.env.PROBE_CONTENT;
        if (process.env.PROBE_CHANGE === "atomic") {
          fs.writeFileSync(target + ".tmp", content);
          fs.renameSync(target + ".tmp", target);
        } else {
          fs.writeFileSync(target, content);
        }
        process.stdout.write("PROBE: startup mutation applied\\n");
      }
    }
  } else if (!relative.startsWith("..") && !path.isAbsolute(relative)) {
    try { if (fs.statSync(file).isDirectory()) sourceDirectoryWatches++; } catch {}
  }
  return watcher;
};
`,
);

async function waitFor(predicate, description, child) {
	const deadline = Date.now() + TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (predicate()) {
			return true;
		}
		if (child.exitCode !== null || child.signalCode !== null) {
			throw new Error(`tsc exited while waiting for ${description}`);
		}
		await delay(20);
	}
	return false;
}

async function runCase(phase, change) {
	const root = path.join(tempDir, `${phase}-${change}`);
	const src = path.join(root, "src");
	for (let index = 0; index < SOURCE_COUNT; index++) {
		const dir = path.join(src, `source-${String(index).padStart(3, "0")}`);
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(
			path.join(dir, "source.ts"),
			"export const value = 'old';\n",
		);
	}
	fs.writeFileSync(
		path.join(root, "tsconfig.json"),
		JSON.stringify({
			compilerOptions: {
				rootDir: "src",
				outDir: "out",
				module: "esnext",
				target: "es2020",
				types: [],
				noEmitOnError: true,
			},
			include: ["src/**/*.ts"],
		}),
	);
	const index = change === "edit" ? 0 : change === "atomic" ? 128 : 255;
	const dir = `source-${String(index).padStart(3, "0")}`;
	const base = change === "add" ? "added" : "source";
	const target = path.join(src, dir, `${base}.ts`);
	const output = path.join(root, "out", dir, `${base}.js`);
	const marker = `${phase}-${change}-observed`;
	const content = `export const value = '${marker}';\n`;
	const child = spawn(
		process.execPath,
		[
			"--require",
			hook,
			tsc,
			"--watch",
			"--project",
			root,
			"--pretty",
			"false",
			"--preserveWatchOutput",
		],
		{
			env: {
				...process.env,
				NODE_OPTIONS: "",
				TSC_WATCHFILE: "",
				TSC_WATCHDIRECTORY: "",
				TSC_NONPOLLING_WATCHER: "",
				PROBE_SOURCE_DIR: src,
				PROBE_PHASE: phase,
				PROBE_TARGET: target,
				PROBE_CONTENT: content,
				PROBE_CHANGE: change,
			},
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	let log = "";
	child.stdout.on("data", (chunk) => (log += chunk));
	child.stderr.on("data", (chunk) => (log += chunk));
	const exited = new Promise((resolve, reject) => {
		child.once("exit", resolve);
		child.once("error", reject);
	});
	const watching = () =>
		/Found \d+ errors?\. Watching for file changes\./.test(log);
	const observed = () =>
		fs.existsSync(output) && fs.readFileSync(output, "utf8").includes(marker);
	try {
		assert.ok(
			await waitFor(watching, "the first watch completion", child),
			log,
		);
		assert.match(log, /Found 0 errors\. Watching for file changes\./);
		assert.match(log, /PROBE: 256 source file watches installed/);
		if (phase === "startup") {
			assert.match(log, /PROBE: startup mutation applied/);
		} else {
			if (phase === "settled") {
				await delay(2_000);
			}
			if (change === "atomic") {
				fs.writeFileSync(`${target}.tmp`, content);
				fs.renameSync(`${target}.tmp`, target);
			} else {
				fs.writeFileSync(target, content);
			}
		}
		const visibleAtReadyObservation = phase === "startup" && observed();
		const eventuallyEmitted = await waitFor(observed, "updated output", child);
		const rebuilds = (log.match(/Starting incremental compilation/g) ?? [])
			.length;
		return {
			phase,
			change,
			visibleAtReadyObservation,
			eventuallyEmitted,
			rebuilds,
			log,
		};
	} finally {
		child.kill("SIGTERM");
		await exited;
	}
}

try {
	const results = [];
	for (const phase of ["startup", "ready", "settled"]) {
		const changes = phase === "settled" ? ["add"] : ["edit", "add", "atomic"];
		for (const change of changes) {
			console.log(`Probe: ${phase} ${change}`);
			let result;
			try {
				result = await runCase(phase, change);
			} catch (error) {
				result = {
					phase,
					change,
					eventuallyEmitted: false,
					error: String(error),
				};
			}
			results.push(result);
			console.log(JSON.stringify(result, null, 2));
		}
	}
	console.log(
		JSON.stringify(
			{
				typescript: typescript.version,
				node: process.version,
				uv: process.versions.uv,
				platform: process.platform,
				osRelease: os.release(),
				sourceDirectoryCount: SOURCE_COUNT,
				results,
			},
			null,
			2,
		),
	);
	if (results.some((result) => !result.eventuallyEmitted)) {
		process.exitCode = 1;
	}
} finally {
	fs.rmSync(tempDir, { recursive: true, force: true });
}
