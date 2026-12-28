import type { TestContext } from "vitest";

import {
	mkdir,
	readFile,
	rename,
	rm,
	unlink,
	utimes,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, it, vi } from "vitest";

import {
	parseVersion,
	WATCH_MIN_NODE_VERSION,
} from "../common/typescript/version.ts";
import { runTsc, runTscAfter, startTscAfter } from "./cli.ts";
import { pathExists, toPlatformSep, writeJson } from "./fs.ts";
import { createProject, ISOLATED_COMPILER_OPTIONS } from "./project.ts";
import { EXTENDED_E2E_TIMEOUT_MS } from "./timeouts.ts";

const READY_LINE = "tsc-after: Watching for file changes.";
// Confirmation delay (2 s) + debounce + follow-up scheduling, with margin.
const REMOVAL_TIMEOUT_MS = 15_000;
const POLL_INTERVAL_MS = 200;
// Past the confirmation delay and the follow-up cap, so a wrong removal would have happened.
const SURVIVAL_WINDOW_MS = 4000;
const FUTURE_MTIME_OFFSET_MS = 6000;
const QUIET_WINDOW_MS = 4000;
const MTIME_MARGIN_WAIT_MS = 1100;
const configuredNodeVersion =
	// eslint-disable-next-line n/no-process-env -- CI selects compatibility runtimes.
	process.env["TSC_AFTER_EXPECTED_NODE_VERSION"];

if (
	// eslint-disable-next-line n/no-process-env -- CLI runtime override.
	process.env["TSC_AFTER_NODE_EXECUTABLE"] !== undefined &&
	(configuredNodeVersion === undefined || configuredNodeVersion === "")
) {
	throw new Error(
		"Set TSC_AFTER_EXPECTED_NODE_VERSION when selecting a compatibility Node executable.",
	);
}
const selectedNodeVersion =
	configuredNodeVersion === undefined || configuredNodeVersion === ""
		? process.versions.node
		: configuredNodeVersion;
const selectedNodeVersionNumber = parseVersion(selectedNodeVersion);
const isWatchUnsupported = selectedNodeVersionNumber < WATCH_MIN_NODE_VERSION;
const supportsStyleText =
	selectedNodeVersionNumber >= parseVersion("21.7.0") ||
	(selectedNodeVersionNumber >= parseVersion("20.12.0") &&
		selectedNodeVersionNumber < parseVersion("21.0.0"));

describe("watch", () => {
	it.skipIf(isWatchUnsupported)(
		"uses pretty status formatting for piped output when FORCE_COLOR is set",
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			const watch = await startWatch(projectDir, onTestFinished, [], false, {
				FORCE_COLOR: "1",
				NO_COLOR: undefined,
				NODE_DISABLE_COLORS: undefined,
			});
			const ready = await watch.waitForLine(READY_LINE);
			const rawLine = watch.rawLines[ready.index] ?? "";

			expect(rawLine.startsWith(supportsStyleText ? "[\u001b[90m" : "[")).toBe(
				true,
			);
			expect(rawLine).toContain(
				`${supportsStyleText ? "\u001b[39m" : ""}] ${READY_LINE}`,
			);
		},
	);

	it.skipIf(isWatchUnsupported)(
		"lets NO_COLOR override FORCE_COLOR for piped output",
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			const watch = await startWatch(projectDir, onTestFinished, [], false, {
				FORCE_COLOR: "1",
				NO_COLOR: "1",
			});
			const ready = await watch.waitForLine(READY_LINE);
			const rawLine = watch.rawLines[ready.index] ?? "";

			expect(rawLine.endsWith(` - ${READY_LINE}`)).toBe(true);
			expect(rawLine).not.toContain("\u001b[");
		},
	);

	it.skipIf(isWatchUnsupported)(
		"uses pretty status formatting for piped output when FORCE_COLOR is 0",
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			const watch = await startWatch(projectDir, onTestFinished, [], false, {
				FORCE_COLOR: "0",
				NO_COLOR: undefined,
				NODE_DISABLE_COLORS: undefined,
			});
			const ready = await watch.waitForLine(READY_LINE);
			const rawLine = watch.rawLines[ready.index] ?? "";

			expect(rawLine.startsWith("[")).toBe(true);
			expect(rawLine).toContain(`] ${READY_LINE}`);
			expect(rawLine).not.toContain("\u001b[");
		},
	);

	it.skipIf(isWatchUnsupported)(
		"uses TypeScript's color selection when NODE_DISABLE_COLORS is set",
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			const watch = await startWatch(projectDir, onTestFinished, [], false, {
				FORCE_COLOR: "1",
				NO_COLOR: undefined,
				NODE_DISABLE_COLORS: "1",
			});
			const ready = await watch.waitForLine(READY_LINE);
			const rawLine = watch.rawLines[ready.index] ?? "";

			expect(rawLine.startsWith(supportsStyleText ? "[\u001b[90m" : "[")).toBe(
				true,
			);
			expect(rawLine).toContain(
				`${supportsStyleText ? "\u001b[39m" : ""}] ${READY_LINE}`,
			);
		},
	);

	it.runIf(isWatchUnsupported)(
		"refuses watch mode on Node.js below 20.19",
		async ({ expect }) => {
			const result = await runTscAfter(["--watch"], { allowFailure: true });

			expect(result.exitCode).toBe(1);
			expect(result.stderr).toBe(
				`error: Refusing to watch input files: '--watch' requires Node.js 20.19 or newer, found ${selectedNodeVersion}.`,
			);
			expect(result.stdout).toBe("");
		},
	);

	it.skipIf(isWatchUnsupported)(
		"copies on startup and removes a stale output only after the confirmation delay",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			await writeConfig(projectDir, {
				incremental: true,
				tsBuildInfoFile: "dist/tsconfig.tsbuildinfo",
			});
			await writeJson(projectDir, "src/schema.json", { version: 1 });
			// An empty program gets no build info file.
			await writeFile(join(projectDir, "src/lib.ts"), "export const a = 1;\n");
			await runTsc([], { cwd: projectDir });
			await writeFile(join(projectDir, "dist/stale.js"), "stale");
			await waitUntilOlderThanMargin();

			const watch = await startWatch(projectDir, onTestFinished, [
				"--copy",
				"src/schema.json:schema.json",
			]);

			await expect(
				pathExists(join(projectDir, "dist/schema.json")),
			).resolves.toBe(true);
			await expect(pathExists(join(projectDir, "dist/stale.js"))).resolves.toBe(
				true,
			);
			expect(watch.lines).toContain(
				toPlatformSep("Skipped (awaiting confirmation): dist/stale.js"),
			);

			await expect(
				waitForPath(join(projectDir, "dist/stale.js"), false),
			).resolves.toBe(false);

			for (const kept of [
				"dist/index.js",
				"dist/lib.js",
				"dist/schema.json",
				"dist/tsconfig.tsbuildinfo",
			]) {
				await expect(pathExists(join(projectDir, kept))).resolves.toBe(true);
			}
		},
	);

	it.skipIf(isWatchUnsupported)(
		"removes the outputs of a deleted source after the delay",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			await writeConfig(projectDir);
			await runTsc([], { cwd: projectDir });
			await startWatch(projectDir, onTestFinished);

			await unlink(join(projectDir, "src/lib.ts"));
			await runTsc([], { cwd: projectDir });

			await expect(
				waitForPath(join(projectDir, "dist/lib.js"), false),
			).resolves.toBe(false);

			await expect(pathExists(join(projectDir, "dist/index.js"))).resolves.toBe(
				true,
			);
		},
	);

	it.skipIf(isWatchUnsupported)(
		"removes the outputs of a renamed source and keeps the new ones",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			await writeConfig(projectDir);
			await runTsc([], { cwd: projectDir });
			await startWatch(projectDir, onTestFinished);

			await rename(
				join(projectDir, "src/lib.ts"),
				join(projectDir, "src/renamed.ts"),
			);
			await runTsc([], { cwd: projectDir });

			await expect(
				waitForPath(join(projectDir, "dist/lib.js"), false),
			).resolves.toBe(false);

			await expect(
				pathExists(join(projectDir, "dist/renamed.js")),
			).resolves.toBe(true);
			await expect(pathExists(join(projectDir, "dist/index.js"))).resolves.toBe(
				true,
			);
		},
	);

	it.skipIf(isWatchUnsupported)(
		"follows a changed outDir without cleaning the previous cleanup root",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			await writeConfig(projectDir);
			await runTsc([], { cwd: projectDir });
			await mkdir(join(projectDir, "build"));
			await writeFile(join(projectDir, "build/stale.js"), "stale");
			await waitUntilOlderThanMargin();
			const watch = await startWatch(projectDir, onTestFinished);

			await writeConfig(projectDir, { outDir: "build" });

			await expect(
				waitForPath(join(projectDir, "build/stale.js"), false),
			).resolves.toBe(false);
			await expect(pathExists(join(projectDir, "dist/index.js"))).resolves.toBe(
				true,
			);

			const secondStalePath = join(projectDir, "build/second-stale.js");
			await writeFile(secondStalePath, "stale");

			await expect(waitForPath(secondStalePath, false)).resolves.toBe(false);
			expect(watch.hasExited).toBe(false);
		},
	);

	it.skipIf(isWatchUnsupported)(
		"recovers when the cleanup root is removed and recreated",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			await writeConfig(projectDir);
			await runTsc([], { cwd: projectDir });
			const watch = await startWatch(projectDir, onTestFinished);

			await rm(join(projectDir, "dist"), { force: true, recursive: true });
			await writeFile(join(projectDir, "src/extra.ts"), "export {};\n");
			await runTsc([], { cwd: projectDir });

			const stalePath = join(projectDir, "dist/stale.js");
			await writeFile(stalePath, "stale");

			await expect(waitForPath(stalePath, false)).resolves.toBe(false);
			expect(watch.hasExited).toBe(false);
		},
	);

	it.skipIf(isWatchUnsupported)(
		"recovers after the project config becomes valid again",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			await writeConfig(projectDir);
			await runTsc([], { cwd: projectDir });
			const watch = await startWatch(projectDir, onTestFinished);
			const fromIndex = watch.lines.length;

			await writeFile(join(projectDir, "tsconfig.json"), "{");
			const failure = await watch.waitForLine(/^error: /v, { fromIndex });

			await writeConfig(projectDir);
			await watch.waitForLine(READY_LINE, { fromIndex: failure.index + 1 });

			expect(watch.hasExited).toBe(false);
		},
	);

	it.skipIf(isWatchUnsupported)(
		"recovers when the first project load fails",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			await writeFile(join(projectDir, "tsconfig.json"), "{");
			const watch = startTscAfter(["--watch", "--verbose"], {
				cwd: projectDir,
				onTestFinished,
			});
			const failure = await watch.waitForLine(/^error: /v);

			expect(watch.lines).not.toContain(READY_LINE);

			await writeConfig(projectDir);
			await watch.waitForLine(READY_LINE, { fromIndex: failure.index + 1 });

			expect(watch.hasExited).toBe(false);
		},
	);

	it.skipIf(isWatchUnsupported)(
		"recovers when a missing copy source is created",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			await writeConfig(projectDir);
			await runTsc([], { cwd: projectDir });
			const watch = startTscAfter(
				[
					"--watch",
					"--verbose",
					"--copy",
					"public/nested/missing.json:assets/missing.json",
				],
				{
					cwd: projectDir,
					onTestFinished,
				},
			);
			const initialFailure = await watch.waitForLine(/^error: /v);

			await mkdir(join(projectDir, "public"));
			const publicFailure = await watch.waitForLine(/^error: /v, {
				fromIndex: initialFailure.index + 1,
			});
			await mkdir(join(projectDir, "public/nested"));
			const nestedFailure = await watch.waitForLine(/^error: /v, {
				fromIndex: publicFailure.index + 1,
			});

			await writeFile(
				join(projectDir, "public/nested/missing.json"),
				'{"value":1}',
			);

			await expect(
				waitForContent(
					join(projectDir, "dist/assets/missing.json"),
					'{"value":1}',
				),
			).resolves.toBe('{"value":1}');
			expect(nestedFailure.index).toBeGreaterThan(publicFailure.index);
			expect(watch.hasExited).toBe(false);
		},
	);

	it.skipIf(isWatchUnsupported)(
		"keeps all outputs when a source is added or edited",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			await writeConfig(projectDir);
			await runTsc([], { cwd: projectDir });
			const watch = await startWatch(projectDir, onTestFinished);

			await writeFile(join(projectDir, "src/extra.ts"), "export {};\n");
			await writeFile(join(projectDir, "src/lib.ts"), "export const a = 1;\n");
			await runTsc([], { cwd: projectDir });
			const fromIndex = watch.lines.length;

			await watch.waitForLine(
				toPlatformSep("Skipped (expected output file): dist/extra.js"),
				{ fromIndex },
			);
			await sleep(SURVIVAL_WINDOW_MS);

			expect(
				watch.lines
					.slice(fromIndex)
					.filter((line) => line.startsWith("Removed")),
			).toStrictEqual([]);

			for (const kept of ["index", "lib", "extra"]) {
				await expect(
					pathExists(join(projectDir, `dist/${kept}.js`)),
				).resolves.toBe(true);
			}
		},
	);

	it.skipIf(isWatchUnsupported)(
		"removes the outputs of a deleted source that nothing imports",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			await writeConfig(projectDir, {}, { include: ["src/**/*.ts"] });
			await writeFile(join(projectDir, "src/index.ts"), 'import "./used";\n');
			await writeFile(join(projectDir, "src/used.ts"), "export {};\n");
			await writeFile(join(projectDir, "src/orphan.ts"), "export {};\n");
			await runTsc([], { cwd: projectDir });
			await startWatch(projectDir, onTestFinished);

			await unlink(join(projectDir, "src/orphan.ts"));
			await runTsc([], { cwd: projectDir });

			await expect(
				waitForPath(join(projectDir, "dist/orphan.js"), false),
			).resolves.toBe(false);

			await expect(pathExists(join(projectDir, "dist/index.js"))).resolves.toBe(
				true,
			);
			await expect(pathExists(join(projectDir, "dist/used.js"))).resolves.toBe(
				true,
			);
		},
	);

	it.skipIf(isWatchUnsupported)(
		"removes the outputs of a deleted source although noEmitOnError blocks emit",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			await writeConfig(projectDir, { noEmitOnError: true });
			await writeFile(
				join(projectDir, "src/broken.ts"),
				"export const value = 1;\n",
			);
			await runTsc([], { cwd: projectDir });
			await startWatch(projectDir, onTestFinished);

			await writeFile(
				join(projectDir, "src/broken.ts"),
				'export const value: number = "text";\n',
			);
			await unlink(join(projectDir, "src/lib.ts"));
			const compilation = await runTsc([], {
				allowFailure: true,
				cwd: projectDir,
			});

			expect(compilation.exitCode).not.toBe(0);

			await expect(
				waitForPath(join(projectDir, "dist/lib.js"), false),
			).resolves.toBe(false);

			await expect(
				pathExists(join(projectDir, "dist/broken.js")),
			).resolves.toBe(true);
		},
	);

	describe("nested copy directory", () => {
		const COPY_ARGS = ["--copy", "public:assets"] as const;

		async function setup(
			projectDir: string,
			onTestFinished: TestContext["onTestFinished"],
		) {
			await writeConfig(projectDir);
			await mkdir(join(projectDir, "public/nested"), { recursive: true });
			await writeFile(join(projectDir, "public/nested/a.txt"), "one");
			await runTsc([], { cwd: projectDir });

			return startWatch(projectDir, onTestFinished, COPY_ARGS);
		}

		it.skipIf(isWatchUnsupported)(
			"mirrors an added file",
			{ timeout: EXTENDED_E2E_TIMEOUT_MS },
			async ({ expect, onTestFinished, task }) => {
				const projectDir = await createProject(task);
				await setup(projectDir, onTestFinished);

				await mkdir(join(projectDir, "public/nested/deeper"), {
					recursive: true,
				});
				await writeFile(join(projectDir, "public/nested/deeper/b.txt"), "b");

				await expect(
					waitForContent(
						join(projectDir, "dist/assets/nested/deeper/b.txt"),
						"b",
					),
				).resolves.toBe("b");
				await expect(
					waitForContent(join(projectDir, "dist/assets/nested/a.txt"), "one"),
				).resolves.toBe("one");
			},
		);

		it.skipIf(isWatchUnsupported)(
			"mirrors an edited file",
			{ timeout: EXTENDED_E2E_TIMEOUT_MS },
			async ({ expect, onTestFinished, task }) => {
				const projectDir = await createProject(task);
				await setup(projectDir, onTestFinished);

				await writeFile(join(projectDir, "public/nested/a.txt"), "edited!");

				await expect(
					waitForContent(
						join(projectDir, "dist/assets/nested/a.txt"),
						"edited!",
					),
				).resolves.toBe("edited!");
			},
		);

		it.skipIf(isWatchUnsupported)(
			"mirrors a deleted file",
			{ timeout: EXTENDED_E2E_TIMEOUT_MS },
			async ({ expect, onTestFinished, task }) => {
				const projectDir = await createProject(task);
				await setup(projectDir, onTestFinished);

				await unlink(join(projectDir, "public/nested/a.txt"));

				await expect(
					waitForPath(join(projectDir, "dist/assets/nested/a.txt"), false),
				).resolves.toBe(false);
			},
		);

		it.skipIf(isWatchUnsupported)(
			"mirrors a renamed file",
			{ timeout: EXTENDED_E2E_TIMEOUT_MS },
			async ({ expect, onTestFinished, task }) => {
				const projectDir = await createProject(task);
				await setup(projectDir, onTestFinished);

				await rename(
					join(projectDir, "public/nested/a.txt"),
					join(projectDir, "public/nested/renamed.txt"),
				);

				await expect(
					waitForContent(
						join(projectDir, "dist/assets/nested/renamed.txt"),
						"one",
					),
				).resolves.toBe("one");
				await expect(
					waitForPath(join(projectDir, "dist/assets/nested/a.txt"), false),
				).resolves.toBe(false);
			},
		);

		it.skipIf(isWatchUnsupported)(
			"mirrors an atomic save",
			{ timeout: EXTENDED_E2E_TIMEOUT_MS },
			async ({ expect, onTestFinished, task }) => {
				const projectDir = await createProject(task);
				await setup(projectDir, onTestFinished);

				await writeFile(join(projectDir, "public/nested/a.txt.tmp"), "saved!");
				await rename(
					join(projectDir, "public/nested/a.txt.tmp"),
					join(projectDir, "public/nested/a.txt"),
				);

				await expect(
					waitForContent(
						join(projectDir, "dist/assets/nested/a.txt"),
						"saved!",
					),
				).resolves.toBe("saved!");
				await expect(
					waitForPath(join(projectDir, "dist/assets/nested/a.txt.tmp"), false),
				).resolves.toBe(false);
			},
		);
	});

	it.skipIf(isWatchUnsupported)(
		"settles after its own copy without looping",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			await writeConfig(projectDir);
			await mkdir(join(projectDir, "public"));
			await runTsc([], { cwd: projectDir });
			const watch = await startWatch(
				projectDir,
				onTestFinished,
				["--copy", "public:assets"],
				false,
			);

			const fromIndex = watch.lines.length;
			await writeFile(join(projectDir, "public/a.txt"), "a");
			await watch.waitForLine(/^tsc-after: Copied 1 file/v, { fromIndex });
			const settledCount = watch.lines.length;
			await sleep(QUIET_WINDOW_MS);

			expect(watch.lines.slice(settledCount)).toStrictEqual([]);
			expect(
				watch.lines.filter((line) => line.includes("Files keep changing")),
			).toStrictEqual([]);
		},
	);

	it.skipIf(isWatchUnsupported)(
		"keeps a freshly modified output whose source is gone",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			await writeConfig(projectDir);
			await runTsc([], { cwd: projectDir });
			const watch = await startWatch(projectDir, onTestFinished);
			const fromIndex = watch.lines.length;

			// Dated ahead so the output is still fresh when the confirming cycle runs.
			const freshPath = join(projectDir, "dist/fresh.js");
			await writeFile(freshPath, "fresh");
			const future = new Date(Date.now() + FUTURE_MTIME_OFFSET_MS);
			await utimes(freshPath, future, future);

			await watch.waitForLine(
				toPlatformSep("Skipped (recently modified): dist/fresh.js"),
				{ fromIndex },
			);

			await expect(pathExists(freshPath)).resolves.toBe(true);
		},
	);

	it.skipIf(isWatchUnsupported)(
		"keeps the output of a source that is deleted and restored within the delay",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			await writeConfig(projectDir);
			await runTsc([], { cwd: projectDir });
			await waitUntilOlderThanMargin();
			const watch = await startWatch(projectDir, onTestFinished);
			const sourcePath = join(projectDir, "src/lib.ts");

			await unlink(sourcePath);
			const planned = await watch.waitForLine(
				toPlatformSep("Skipped (awaiting confirmation): dist/lib.js"),
			);
			await writeFile(sourcePath, "");
			await watch.waitForLine(
				toPlatformSep("Skipped (expected output file): dist/lib.js"),
				{ fromIndex: planned.index + 1 },
			);
			await sleep(SURVIVAL_WINDOW_MS);

			await expect(pathExists(join(projectDir, "dist/lib.js"))).resolves.toBe(
				true,
			);
		},
	);

	it.skipIf(isWatchUnsupported || process.platform === "win32")(
		"refuses an unsafe recursive watch but keeps running",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			await writeConfig(projectDir);
			await runTsc([], { cwd: projectDir });

			// The home directory inside outDir makes outDir "at or above the home directory".
			const watch = startTscAfter(["--watch", "--verbose"], {
				cwd: projectDir,
				env: { HOME: join(projectDir, "dist") },
				onTestFinished,
			});

			await watch.waitForLine(
				/^error: Refusing to watch '.*dist' recursively: it is at or above the home directory\.$/v,
			);
			await sleep(QUIET_WINDOW_MS / 4);

			expect(watch.hasExited).toBe(false);
			expect(watch.lines).not.toContain(READY_LINE);
		},
	);

	it.skipIf(isWatchUnsupported || process.platform === "win32")(
		"exits by SIGINT without further output",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, onTestFinished, task }) => {
			const projectDir = await createProject(task);
			await writeConfig(projectDir);
			const watch = await startWatch(projectDir, onTestFinished);
			const lineCount = watch.lines.length;

			const outcome = await watch.kill("SIGINT");
			await sleep(POLL_INTERVAL_MS);

			expect(outcome).toStrictEqual({
				exitCode: undefined,
				signal: "SIGINT",
			});
			expect(watch.lines).toHaveLength(lineCount);
		},
	);
});

async function startWatch(
	projectDir: string,
	onTestFinished: TestContext["onTestFinished"],
	extraArgs: readonly string[] = [],
	verbose = true,
	env?: Record<string, string | undefined>,
) {
	const watch = startTscAfter(
		["--watch", ...(verbose ? ["--verbose"] : []), ...extraArgs],
		{
			cwd: projectDir,
			...(env === undefined ? {} : { env }),
			onTestFinished,
		},
	);
	await watch.waitForLine(READY_LINE);
	return watch;
}

/** Outputs written by the test must be older than the mtime margin, or the first cycle keeps them as fresh. */
async function waitForContent(
	filePath: string,
	content: string,
): Promise<string> {
	return vi.waitFor(
		async () => {
			const actual = await readFile(filePath, "utf8");
			if (actual !== content) {
				throw new Error(`Expected ${filePath} to contain ${content}.`);
			}
			return actual;
		},
		{ interval: POLL_INTERVAL_MS, timeout: REMOVAL_TIMEOUT_MS },
	);
}

async function waitForPath(
	filePath: string,
	exists: boolean,
): Promise<boolean> {
	return vi.waitFor(
		async () => {
			const actual = await pathExists(filePath);
			if (actual !== exists) {
				throw new Error(
					`Expected ${filePath} existence to be ${String(exists)}.`,
				);
			}
			return actual;
		},
		{ interval: POLL_INTERVAL_MS, timeout: REMOVAL_TIMEOUT_MS },
	);
}

async function writeConfig(
	projectDir: string,
	compilerOptions: Record<string, unknown> = {},
	extra: Record<string, unknown> = {},
): Promise<void> {
	await writeJson(projectDir, "tsconfig.json", {
		compilerOptions: {
			...ISOLATED_COMPILER_OPTIONS,
			outDir: "dist",
			rootDir: "src",
			...compilerOptions,
		},
		...extra,
	});
}

/** Outputs written by the test must be older than the mtime margin, or the first cycle keeps them as fresh. */
async function waitUntilOlderThanMargin(): Promise<void> {
	await sleep(MTIME_MARGIN_WAIT_MS);
}
