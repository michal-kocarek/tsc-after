import type { watch as chokidarWatch } from "chokidar";

import { FSWatcher } from "chokidar";
import { readdirSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it, vi } from "vitest";

import { writeJson } from "../../__tests__/fs.ts";
import {
	createProject,
	ISOLATED_COMPILER_OPTIONS,
} from "../../__tests__/project.ts";
import { EXTENDED_E2E_TIMEOUT_MS } from "../../__tests__/timeouts.ts";
import { parseArgs } from "../../common/util.ts";
import { watch } from "../watch.ts";

const WAIT_FOR_WATCH_MS = 10_000;
const mockedWatch = vi.hoisted(() => vi.fn<typeof chokidarWatch>());

vi.mock(import("chokidar"), async (importOriginal) => ({
	...(await importOriginal()),
	watch: mockedWatch,
}));

describe(watch, { concurrent: false }, () => {
	it(
		"reports a watcher close failure instead of re-raising the shutdown signal",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, task }) => {
			const watchers: TestWatcher[] = [];
			mockedWatch.mockImplementation((paths) => {
				const watcher = new TestWatcher(
					typeof paths === "string" ? [paths] : paths,
				);
				watchers.push(watcher);
				return watcher;
			});
			const originalCwd = process.cwd();
			const originalExitCode = process.exitCode;
			const log = vi.spyOn(console, "log").mockReturnValue();
			vi.spyOn(console, "error").mockReturnValue();
			const kill = vi.spyOn(process, "kill").mockReturnValue(true);
			let completion: Promise<unknown> | undefined;
			try {
				const projectDir = await createProject(task);
				process.chdir(projectDir);
				const closeError = new Error("watcher close failed");
				completion = watch(parseArgs(["--watch"])).then(
					() => undefined,
					(error: unknown) => error,
				);
				await vi.waitFor(
					() => {
						expect(log).toHaveBeenCalledWith(
							expect.stringContaining("Watching for file changes."),
						);
					},
					{ timeout: WAIT_FOR_WATCH_MS },
				);
				const watcher = watchers[0];
				if (watcher === undefined) {
					throw new Error("Expected Chokidar to start a watcher.");
				}
				watcher.closeError = closeError;
				process.emit("SIGINT");

				await expect(completion).resolves.toBe(closeError);
				expect(kill).not.toHaveBeenCalled();

				completion = undefined;
			} finally {
				if (completion !== undefined) {
					process.emit("SIGINT");
					await completion;
				}
				process.chdir(originalCwd);
				process.exitCode = originalExitCode;
			}
		},
	);

	it(
		"propagates a process.kill failure from shutdown",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, task }) => {
			const watchers: TestWatcher[] = [];
			mockedWatch.mockImplementation((paths) => {
				const watcher = new TestWatcher(
					typeof paths === "string" ? [paths] : paths,
				);
				watchers.push(watcher);
				return watcher;
			});
			const originalCwd = process.cwd();
			const originalExitCode = process.exitCode;
			const log = vi.spyOn(console, "log").mockReturnValue();
			vi.spyOn(console, "error").mockReturnValue();
			const killError = new Error("signal re-send failed");
			const kill = vi.spyOn(process, "kill").mockImplementation(() => {
				throw killError;
			});
			let completion: Promise<unknown> | undefined;
			try {
				const projectDir = await createProject(task);
				process.chdir(projectDir);
				completion = watch(parseArgs(["--watch"])).then(
					() => undefined,
					(error: unknown) => error,
				);
				await vi.waitFor(
					() => {
						expect(log).toHaveBeenCalledWith(
							expect.stringContaining("Watching for file changes."),
						);
					},
					{ timeout: WAIT_FOR_WATCH_MS },
				);
				const watcher = watchers[0];
				if (watcher === undefined) {
					throw new Error("Expected Chokidar to start a watcher.");
				}
				process.emit("SIGINT");

				await expect(completion).resolves.toBe(killError);
				expect(kill).toHaveBeenCalledWith(process.pid, "SIGINT");

				completion = undefined;
			} finally {
				if (completion !== undefined) {
					process.emit("SIGINT");
					await completion;
				}
				process.chdir(originalCwd);
				process.exitCode = originalExitCode;
			}
		},
	);

	it(
		"rebuilds watches after a watcher error and responds to a later change",
		{ timeout: EXTENDED_E2E_TIMEOUT_MS },
		async ({ expect, task }) => {
			const watchers: TestWatcher[] = [];
			mockedWatch.mockImplementation((paths) => {
				const watcher = new TestWatcher(
					typeof paths === "string" ? [paths] : paths,
				);
				watchers.push(watcher);
				return watcher;
			});

			const originalCwd = process.cwd();
			const originalExitCode = process.exitCode;
			const log = vi.spyOn(console, "log").mockReturnValue();
			const errorLog = vi.spyOn(console, "error").mockReturnValue();
			const kill = vi.spyOn(process, "kill").mockReturnValue(true);
			let session: Promise<void> | undefined;
			let completion:
				| Promise<
						{ error: unknown; result: "rejected" } | { result: "resolved" }
				  >
				| undefined;

			try {
				const projectDir = await createProject(task);
				process.chdir(projectDir);
				await writeJson(projectDir, "tsconfig.json", {
					compilerOptions: {
						...ISOLATED_COMPILER_OPTIONS,
						outDir: "dist",
						rootDir: "src",
					},
				});
				await mkdir(join(projectDir, "public"));
				await writeFile(join(projectDir, "public/initial.txt"), "initial");

				session = watch(
					parseArgs(["--watch", "--verbose", "--copy", "public:assets"]),
				);
				completion = session.then(
					() => ({ result: "resolved" as const }),
					(reason: unknown) => ({ error: reason, result: "rejected" as const }),
				);

				await vi.waitFor(
					() => {
						expect(
							log.mock.calls.some(
								([message]) =>
									typeof message === "string" &&
									message.includes("tsc-after: Watching for file changes."),
							),
						).toBe(true);
					},
					{ timeout: WAIT_FOR_WATCH_MS },
				);

				const initialCount = watchers.length;
				const firstWatcher = watchers[0];
				if (firstWatcher === undefined) {
					throw new Error("Expected Chokidar to start at least one watcher.");
				}
				firstWatcher.emit(
					"error",
					new Error("synthetic watcher error: path\n\u001b[31m.txt"),
				);

				await vi.waitFor(
					() => {
						expect(watchers.length).toBeGreaterThan(initialCount);
						expect(
							watchers
								.slice(0, initialCount)
								.every((watcher) => watcher.isClosed),
						).toBe(true);
					},
					{ timeout: WAIT_FOR_WATCH_MS },
				);

				expect(errorLog).toHaveBeenCalledWith(
					expect.stringContaining(
						"Watching failed: synthetic watcher error: path\\n\\u001b[31m.txt",
					),
				);

				const changedSourcePath = join(projectDir, "public/after-error.txt");
				await writeFile(changedSourcePath, "after error");
				for (const watcher of watchers.slice(initialCount)) {
					watcher.emit("all", "add", changedSourcePath);
				}

				await vi.waitFor(
					async () => {
						await expect(
							readFile(join(projectDir, "dist/assets/after-error.txt"), "utf8"),
						).resolves.toBe("after error");
					},
					{ timeout: WAIT_FOR_WATCH_MS },
				);

				process.emit("SIGINT");

				await expect(completion).resolves.toStrictEqual({ result: "resolved" });
				expect(kill).toHaveBeenCalledWith(process.pid, "SIGINT");

				session = undefined;
			} finally {
				if (session !== undefined) {
					process.emit("SIGINT");
					await completion;
				}
				process.chdir(originalCwd);
				process.exitCode = originalExitCode;
			}
		},
	);
});

class TestWatcher extends FSWatcher {
	closeError: Error | undefined;
	isClosed = false;
	private readonly paths: string[];

	constructor(paths: string[]) {
		super();
		this.paths = paths;
		queueMicrotask(() => this.emit("ready"));
	}

	override close(): Promise<void> {
		this.isClosed = true;
		if (this.closeError !== undefined) {
			return Promise.reject(this.closeError);
		}
		return Promise.resolve();
	}

	override getWatched(): Record<string, string[]> {
		const watched = new Map<string, string[]>();
		const readDirectory = (dirPath: string) => {
			try {
				const entries = readdirSync(dirPath, {
					encoding: "utf8",
					withFileTypes: true,
				});
				watched.set(
					dirPath,
					entries.map(({ name }) => name),
				);
				for (const entry of entries) {
					if (entry.isDirectory()) {
						readDirectory(join(dirPath, entry.name));
					}
				}
			} catch {
				watched.set(dirPath, []);
			}
		};
		for (const dirPath of this.paths) {
			readDirectory(dirPath);
		}
		return Object.fromEntries(watched);
	}
}
