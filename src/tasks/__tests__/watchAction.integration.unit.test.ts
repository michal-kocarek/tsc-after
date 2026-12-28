import type { watch as chokidarWatch } from "chokidar";

import { FSWatcher } from "chokidar";
import { readdirSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it, vi } from "vitest";

import {
	ISOLATED_COMPILER_OPTIONS,
	withProject,
	writeJson,
} from "../../__tests__/project.ts";
import { parseArgs } from "../../common/util.ts";
import { watchAction } from "../watchAction.ts";

const mockedWatch = vi.hoisted(() => vi.fn<typeof chokidarWatch>());

vi.mock(import("chokidar"), async (importOriginal) => ({
	...(await importOriginal()),
	watch: mockedWatch,
}));

describe(watchAction, { concurrent: false }, () => {
	it("rebuilds watches after a watcher error and responds to a later change", async ({
		expect,
		task,
	}) => {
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
			| Promise<{ error: unknown; result: "rejected" } | { result: "resolved" }>
			| undefined;

		try {
			await withProject(task, async (projectDir) => {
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

				session = watchAction(
					parseArgs(["--watch", "--verbose", "--copy", "public:assets"]),
				);
				completion = session.then(
					() => ({ result: "resolved" as const }),
					(reason: unknown) => ({ error: reason, result: "rejected" as const }),
				);

				await vi.waitFor(() => {
					expect(
						log.mock.calls.some(
							([message]) =>
								typeof message === "string" &&
								message.includes("tsc-after: Watching for file changes."),
						),
					).toBe(true);
				});

				const initialCount = watchers.length;
				const firstWatcher = watchers[0];
				if (firstWatcher === undefined) {
					throw new Error("Expected Chokidar to start at least one watcher.");
				}
				firstWatcher.emit("error", new Error("synthetic watcher error"));

				await vi.waitFor(() => {
					expect(watchers.length).toBeGreaterThan(initialCount);
					expect(
						watchers
							.slice(0, initialCount)
							.every((watcher) => watcher.isClosed),
					).toBe(true);
				});

				expect(errorLog).toHaveBeenCalledWith(
					expect.stringContaining("Watching failed: synthetic watcher error"),
				);

				const changedSourcePath = join(projectDir, "public/after-error.txt");
				await writeFile(changedSourcePath, "after error");
				for (const watcher of watchers.slice(initialCount)) {
					watcher.emit("all", "add", changedSourcePath);
				}

				await vi.waitFor(async () => {
					await expect(
						readFile(join(projectDir, "dist/assets/after-error.txt"), "utf8"),
					).resolves.toBe("after error");
				});

				process.emit("SIGINT");

				await expect(completion).resolves.toStrictEqual({ result: "resolved" });
				expect(kill).toHaveBeenCalledWith(process.pid, "SIGINT");

				session = undefined;
			});
		} finally {
			if (session !== undefined) {
				process.emit("SIGINT");
				await completion;
			}
			process.chdir(originalCwd);
			process.exitCode = originalExitCode;
		}
	});
});

class TestWatcher extends FSWatcher {
	isClosed = false;
	private readonly paths: string[];

	constructor(paths: string[]) {
		super();
		this.paths = paths;
		queueMicrotask(() => this.emit("ready"));
	}

	override close(): Promise<void> {
		this.isClosed = true;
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
