import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	afterEach,
	beforeEach,
	describe,
	it,
	type MockInstance,
	vi,
} from "vitest";

import type { Project } from "../../common/project.ts";
import type { AppliedCycle, PreparedCycle } from "../controller.ts";

import {
	WATCH_CONFIRM_DELAY_MS,
	WATCH_DEBOUNCE_MS,
	WATCH_MAX_CHANGING_CYCLES,
	WATCH_MAX_DELAY_MS,
	WATCH_MAX_DISCARDED_PLANS,
	WATCH_MAX_FOLLOW_UPS,
	WATCH_MAX_FUTURE_SKEW_MS,
} from "../../common/constants.ts";
import { UserError } from "../../common/errors.ts";
import { applyCycle, planCycle } from "../../cycle.ts";
import { WatchController } from "../controller.ts";
import { WatchRemovalSafety } from "../removalSafety.ts";

const READY_LINE = "Watching for file changes.";
const OLD_TIME_S = 1_000_000_000;
const LONG_WAIT_MS = 120_000;
const FLUSH_ROUNDS = 3;
const STEP_MS = 100;

let originalExitCode: typeof process.exitCode;
let log: MockInstance<typeof console.log>;
let error: MockInstance<typeof console.error>;

describe(WatchController, { concurrent: false }, () => {
	beforeEach(() => {
		originalExitCode = process.exitCode;
		process.exitCode = undefined;
		log = vi.spyOn(console, "log").mockReturnValue();
		error = vi.spyOn(console, "error").mockReturnValue();
		vi.useFakeTimers({
			toFake: ["Date", "clearTimeout", "setTimeout"],
		});
	});

	afterEach(() => {
		vi.useRealTimers();
		process.exitCode = originalExitCode;
	});

	it("runs the startup cycle after the quiet period", async ({ expect }) => {
		const { controller, prepare } = createHarness();

		controller.start();
		await advance(WATCH_DEBOUNCE_MS - 1);

		expect(prepare).not.toHaveBeenCalled();

		await advance(1);

		expect(prepare).toHaveBeenCalledTimes(1);

		await controller.stop();
	});

	it("keeps public operations bound when detached", async ({ expect }) => {
		const { close, controller, prepare } = createHarness();
		const { done, notifyChange, start, stop } = controller;

		start();
		notifyChange();
		await advance(WATCH_DEBOUNCE_MS);
		await stop();

		expect(prepare).toHaveBeenCalledTimes(1);
		expect(close).toHaveBeenCalledTimes(1);
		await expect(done).resolves.toBeUndefined();
	});

	it("runs one cycle for a burst of events", async ({ expect }) => {
		const { controller, prepare } = createHarness();
		controller.start();
		await advance(WATCH_DEBOUNCE_MS);

		expect(prepare).toHaveBeenCalledTimes(1);

		for (let index = 0; index < 3; index++) {
			controller.notifyChange();
			await advance(100);
		}

		expect(prepare).toHaveBeenCalledTimes(1);

		await advance(WATCH_DEBOUNCE_MS - 100);

		expect(prepare).toHaveBeenCalledTimes(2);

		await controller.stop();
	});

	it("starts a cycle once the maximum delay passes during a steady stream of events", async ({
		expect,
	}) => {
		const { controller, prepare } = createHarness();
		controller.start();
		await advance(WATCH_DEBOUNCE_MS);

		const stepMs = 100;
		let elapsed = 0;
		while (elapsed < WATCH_MAX_DELAY_MS - stepMs) {
			controller.notifyChange();
			await advance(stepMs);
			elapsed += stepMs;
		}

		expect(prepare).toHaveBeenCalledTimes(1);

		await advance(WATCH_MAX_DELAY_MS - elapsed - 1);

		expect(prepare).toHaveBeenCalledTimes(1);

		await advance(1);

		expect(prepare).toHaveBeenCalledTimes(2);

		await controller.stop();
	});

	it("schedules another cycle for an event during a cycle without overlapping", async ({
		expect,
	}) => {
		const gate = createGate();
		const { controller, prepare } = createHarness({
			prepare: async (startedAt) => {
				if (startedAt >= 0 && gate.isOpen()) {
					return { apply: () => createApplied() };
				}
				await gate.promise;
				return { apply: () => createApplied() };
			},
		});
		controller.start();
		await advance(WATCH_DEBOUNCE_MS);

		expect(prepare).toHaveBeenCalledTimes(1);

		controller.notifyChange();
		await advance(WATCH_MAX_DELAY_MS);

		expect(prepare).toHaveBeenCalledTimes(1);

		gate.open();
		await advance(WATCH_DEBOUNCE_MS);

		expect(prepare).toHaveBeenCalledTimes(2);

		await controller.stop();
	});

	it("discards a plan silently when a change arrives during planning", async ({
		expect,
	}) => {
		const gate = createGate();
		const { apply, controller } = createHarness({
			prepare: async () => {
				await gate.promise;
				return { apply: () => createApplied() };
			},
		});
		controller.start();
		await advance(WATCH_DEBOUNCE_MS);

		controller.notifyChange();
		gate.open();
		await advance(0);

		expect(apply).not.toHaveBeenCalled();
		expect(log).not.toHaveBeenCalled();

		await controller.stop();
	});

	it("does not change removal safety for an invalidated cycle", async ({
		expect,
		onTestFinished,
	}) => {
		const projectDir = fs.mkdtempSync(
			path.join(os.tmpdir(), "tsc-after-watch-controller-"),
		);
		onTestFinished(() => {
			fs.rmSync(projectDir, { force: true, recursive: true });
		});

		const firstRemovalPath = createOldOutputFile(projectDir, "first.js");
		const project: Project = {
			configFilePath: path.join(projectDir, "tsconfig.json"),
			declarationDir: undefined,
			extendedConfigFilePaths: [],
			outDir: path.join(projectDir, "dist"),
			outputPaths: new Set(),
			rootDir: path.join(projectDir, "src"),
			sourceFileNames: [],
			useCaseSensitiveFileNames: true,
		};
		const removalSafety = new WatchRemovalSafety();
		const gate = createGate();
		let prepareCount = 0;
		let secondRemovalPath = "";
		const controller = new WatchController({
			close: () => Promise.resolve(),
			cycle: {
				prepare: async (cycleStartedAt) => {
					prepareCount++;
					if (prepareCount === 2) {
						project.outputPaths = new Set([firstRemovalPath]);
						secondRemovalPath = createOldOutputFile(projectDir, "second.js");
					} else if (prepareCount === 3) {
						project.outputPaths = new Set();
					}
					const plan = planCycle({ copyEntries: [] }, project, projectDir);
					if (prepareCount === 2) {
						await gate.promise;
					}

					return {
						apply: () => {
							const result = applyCycle(plan, {
								dry: false,
								noClean: false,
								watch: removalSafety.getCleanupOptions(project, cycleStartedAt),
							});
							const verdicts = result.cleanupResults.flatMap(
								({ verdicts: rootVerdicts }) => rootVerdicts,
							);
							const heldBack = verdicts.filter(
								(verdict) => verdict.type === "heldBack",
							);

							return {
								changedFiles: verdicts.some(
									({ type }) => type === "removeDir" || type === "removeFile",
								),
								heldBackPaths: heldBack.map(({ path: filePath }) => filePath),
								report: () => undefined,
								retryAt: heldBack.reduce<number | undefined>(
									(earliest, { retryAt }) =>
										earliest === undefined
											? retryAt
											: Math.min(earliest, retryAt),
									undefined,
								),
							};
						},
					};
				},
			},
			verbose: false,
		});

		controller.start();
		try {
			await advance(WATCH_DEBOUNCE_MS);

			expect(fs.existsSync(firstRemovalPath)).toBe(true);

			await advance(WATCH_CONFIRM_DELAY_MS);

			expect(prepareCount).toBe(2);

			controller.notifyChange();
			gate.open();
			await advance(0);

			expect(fs.existsSync(firstRemovalPath)).toBe(true);
			expect(fs.existsSync(secondRemovalPath)).toBe(true);

			await advance(WATCH_DEBOUNCE_MS);

			expect(fs.existsSync(firstRemovalPath)).toBe(false);
			expect(fs.existsSync(secondRemovalPath)).toBe(true);

			await advance(WATCH_CONFIRM_DELAY_MS - 1);

			expect(fs.existsSync(secondRemovalPath)).toBe(true);

			await advance(1);

			expect(fs.existsSync(secondRemovalPath)).toBe(false);
		} finally {
			gate.open();
			await controller.stop();
		}
	});

	it("reports once and throttles after repeated discarded plans", async ({
		expect,
	}) => {
		let changing = true;
		const { apply, controller, prepare } = createHarness({
			prepare: (_startedAt, self) => {
				if (changing) {
					self.notifyChange();
				}
				return Promise.resolve({ apply: () => createApplied() });
			},
		});
		controller.start();
		await advance(LONG_WAIT_MS / 6);

		const startedAts = prepare.mock.calls.map(([startedAt]) => startedAt);
		const throttledGaps = startedAts
			.slice(WATCH_MAX_DISCARDED_PLANS)
			.map(
				(startedAt, index) =>
					startedAt - (startedAts[WATCH_MAX_DISCARDED_PLANS + index - 1] ?? 0),
			);

		expect(Math.min(...throttledGaps)).toBeGreaterThanOrEqual(
			WATCH_MAX_DELAY_MS,
		);

		expect(startedAts.length).toBeGreaterThan(WATCH_MAX_DISCARDED_PLANS);
		expect(apply).not.toHaveBeenCalled();
		expect(
			lines(log).filter((line) =>
				line.includes("keep changing while planning"),
			),
		).toHaveLength(1);

		changing = false;
		await advance(WATCH_MAX_DELAY_MS);

		expect(apply).toHaveBeenCalledTimes(1);
		expect(
			lines(log).filter((line) =>
				line.includes("keep changing while planning"),
			),
		).toHaveLength(1);

		await controller.stop();
	});

	it("discards a plan when an event is delivered right after planning resolves", async ({
		expect,
	}) => {
		const { apply, controller } = createHarness({
			prepare: (_startedAt, self) => {
				setImmediate(() => {
					self.notifyChange();
				});
				return Promise.resolve({ apply: () => createApplied() });
			},
		});
		controller.start();
		await advance(WATCH_DEBOUNCE_MS);

		expect(apply).not.toHaveBeenCalled();

		await controller.stop();
	});

	it("does not throttle or warn when applied plans interrupt the discards", async ({
		expect,
	}) => {
		const script = [
			...Array.from({ length: WATCH_MAX_DISCARDED_PLANS - 1 }, () => true),
			false,
		];
		let calls = 0;
		const { apply, controller, prepare } = createHarness({
			prepare: (_startedAt, self) => {
				if (script[calls % script.length] === true) {
					self.notifyChange();
				}
				calls++;
				return Promise.resolve({ apply: () => createApplied() });
			},
		});
		const waitMs = WATCH_DEBOUNCE_MS * (WATCH_MAX_DISCARDED_PLANS + 2);
		controller.start();
		await advance(waitMs);

		expect(prepare).toHaveBeenCalledTimes(WATCH_MAX_DISCARDED_PLANS);
		expect(apply).toHaveBeenCalledTimes(1);

		controller.notifyChange();
		await advance(waitMs);

		expect(prepare).toHaveBeenCalledTimes(2 * WATCH_MAX_DISCARDED_PLANS);
		expect(apply).toHaveBeenCalledTimes(2);
		expect(
			lines(log).filter((line) =>
				line.includes("keep changing while planning"),
			),
		).toHaveLength(0);

		await controller.stop();
	});

	it("reports a loop once, throttles, keeps the work, and resets after a cycle changes nothing", async ({
		expect,
	}) => {
		let changedFiles = true;
		const { controller, prepare } = createHarness({
			applied: () => createApplied({ changedFiles }),
		});
		controller.start();
		await advance(WATCH_DEBOUNCE_MS);
		for (let index = 1; index < WATCH_MAX_CHANGING_CYCLES; index++) {
			controller.notifyChange();
			await advance(WATCH_DEBOUNCE_MS);
		}

		expect(prepare).toHaveBeenCalledTimes(WATCH_MAX_CHANGING_CYCLES);
		expect(
			lines(log).filter((line) => line.includes("keep changing from cycle")),
		).toHaveLength(1);

		controller.notifyChange();
		await advance(WATCH_MAX_DELAY_MS - 1);

		expect(prepare).toHaveBeenCalledTimes(WATCH_MAX_CHANGING_CYCLES);

		changedFiles = false;
		await advance(1);

		expect(prepare).toHaveBeenCalledTimes(WATCH_MAX_CHANGING_CYCLES + 1);

		controller.notifyChange();
		await advance(WATCH_DEBOUNCE_MS);

		expect(prepare).toHaveBeenCalledTimes(WATCH_MAX_CHANGING_CYCLES + 2);
		expect(
			lines(log).filter((line) => line.includes("keep changing from cycle")),
		).toHaveLength(1);

		await controller.stop();
	});

	it("follows up at the earliest retry time without events", async ({
		expect,
	}) => {
		const retryAfterMs = 2000;
		let held = true;
		const { controller, prepare } = createHarness({
			applied: () => {
				const result = held
					? createApplied({
							heldBackPaths: ["dist/old.js"],
							retryAt: Date.now() + retryAfterMs,
						})
					: createApplied();
				held = false;
				return result;
			},
		});
		controller.start();
		await advance(WATCH_DEBOUNCE_MS);

		expect(prepare).toHaveBeenCalledTimes(1);

		await advance(retryAfterMs - 1);

		expect(prepare).toHaveBeenCalledTimes(1);

		await advance(1);

		expect(prepare).toHaveBeenCalledTimes(2);

		await controller.stop();
	});

	it("stops follow-ups after the cap, reports pending entries once, and resumes on an event", async ({
		expect,
	}) => {
		const retryAfterMs = 1000;
		const { controller, prepare } = createHarness({
			applied: () =>
				createApplied({
					heldBackPaths: ["dist/old.js"],
					retryAt: Date.now() + retryAfterMs,
				}),
		});
		controller.start();
		await advance(LONG_WAIT_MS);

		expect(prepare).toHaveBeenCalledTimes(1 + WATCH_MAX_FOLLOW_UPS);

		const pendingLines = lines(log).filter((line) =>
			line.includes("still pending removal"),
		);

		expect(pendingLines).toHaveLength(1);
		expect(pendingLines[0]).toContain("1 entry");
		expect(lines(log).some((line) => line.includes("Pending:"))).toBe(false);

		controller.notifyChange();
		await advance(WATCH_DEBOUNCE_MS);

		expect(prepare).toHaveBeenCalledTimes(2 + WATCH_MAX_FOLLOW_UPS);

		await controller.stop();
	});

	it("lists pending entries after the follow-up cap only with verbose", async ({
		expect,
	}) => {
		const { controller } = createHarness({
			applied: () =>
				createApplied({
					heldBackPaths: ["dist/old.js"],
					retryAt: Date.now() + 1000,
				}),
			verbose: true,
		});
		controller.start();
		await advance(LONG_WAIT_MS);

		expect(lines(log)).toContain("Pending: dist/old.js");

		await controller.stop();
	});

	it("reports a retry time far in the future once and does not schedule it", async ({
		expect,
	}) => {
		const { controller, prepare } = createHarness({
			applied: () =>
				createApplied({
					heldBackPaths: ["dist/old.js"],
					retryAt: Date.now() + WATCH_MAX_FUTURE_SKEW_MS + 1000,
				}),
		});
		controller.start();
		await advance(LONG_WAIT_MS);

		expect(prepare).toHaveBeenCalledTimes(1);
		expect(
			lines(log).filter((line) => line.includes("far in the future")),
		).toHaveLength(1);

		await controller.stop();
	});

	it("ends only the cycle on a UserError, prints it on every failed cycle, and retries", async ({
		expect,
	}) => {
		let failures = 2;
		const { controller, prepare } = createHarness({
			prepare: () => {
				if (failures > 0) {
					failures--;
					return Promise.reject(new UserError("Refusing to do it."));
				}
				return Promise.resolve({ apply: () => createApplied() });
			},
		});
		controller.start();
		await advance(WATCH_DEBOUNCE_MS);

		expect(error).toHaveBeenCalledTimes(1);
		expect(error).toHaveBeenLastCalledWith(
			expect.stringContaining("Refusing to do it."),
		);

		await advance(WATCH_MAX_DELAY_MS);

		expect(error).toHaveBeenCalledTimes(2);

		await advance(WATCH_MAX_DELAY_MS);

		expect(prepare).toHaveBeenCalledTimes(3);
		expect(error).toHaveBeenCalledTimes(2);
		expect(lines(log).filter((line) => line.includes(READY_LINE))).toHaveLength(
			1,
		);

		await controller.stop();
	});

	it("ends only the cycle on a filesystem race", async ({ expect }) => {
		let failures = 1;
		const { controller, prepare } = createHarness({
			applied: () => {
				if (failures > 0) {
					failures--;
					throw Object.assign(new Error("directory vanished"), {
						code: "ENOENT",
					});
				}
				return createApplied();
			},
		});
		controller.start();
		await advance(WATCH_DEBOUNCE_MS);

		expect(error).toHaveBeenCalledTimes(1);

		await advance(WATCH_MAX_DELAY_MS);

		expect(prepare).toHaveBeenCalledTimes(2);

		await controller.stop();

		await expect(controller.done).resolves.toBeUndefined();
	});

	it("stops the session and releases resources on an unexpected error", async ({
		expect,
	}) => {
		const { close, controller, prepare } = createHarness({
			prepare: () => Promise.reject(new TypeError("unexpected")),
		});
		controller.start();
		await advance(WATCH_DEBOUNCE_MS);

		await expect(controller.done).rejects.toThrow("unexpected");
		expect(close).toHaveBeenCalledTimes(1);

		controller.notifyChange();
		await advance(LONG_WAIT_MS);

		expect(prepare).toHaveBeenCalledTimes(1);
	});

	it("resets the exit code after a successful cycle following failures", async ({
		expect,
	}) => {
		let failures = 1;
		const { controller } = createHarness({
			prepare: () => {
				if (failures > 0) {
					failures--;
					return Promise.reject(new UserError("Refusing."));
				}
				return Promise.resolve({ apply: () => createApplied() });
			},
		});
		controller.start();
		await advance(WATCH_DEBOUNCE_MS);

		expect(process.exitCode).toBe(1);

		await advance(WATCH_MAX_DELAY_MS);

		expect(process.exitCode).toBe(0);

		await controller.stop();
	});

	it("prints the readiness line once, and again after recovering from a failure", async ({
		expect,
	}) => {
		let failing = false;
		const { controller } = createHarness({
			prepare: () =>
				failing
					? Promise.reject(new UserError("Refusing."))
					: Promise.resolve({ apply: () => createApplied() }),
		});
		const readyCount = () =>
			lines(log).filter((line) => line.includes(READY_LINE)).length;

		controller.start();
		await advance(WATCH_DEBOUNCE_MS);
		controller.notifyChange();
		await advance(WATCH_DEBOUNCE_MS);

		expect(readyCount()).toBe(1);

		failing = true;
		controller.notifyChange();
		await advance(WATCH_DEBOUNCE_MS);
		failing = false;
		await advance(WATCH_MAX_DELAY_MS);

		expect(readyCount()).toBe(2);

		await controller.stop();
	});

	it("releases resources once and cancels timers on stop", async ({
		expect,
	}) => {
		const { close, controller, prepare } = createHarness();
		controller.start();

		await controller.stop();
		await controller.stop();
		controller.notifyChange();
		await advance(LONG_WAIT_MS);

		expect(close).toHaveBeenCalledTimes(1);
		expect(prepare).not.toHaveBeenCalled();
		await expect(controller.done).resolves.toBeUndefined();
	});

	it("never plans again after stop, even with a follow-up scheduled", async ({
		expect,
	}) => {
		const retryAfterMs = 2000;
		const { controller, prepare } = createHarness({
			applied: () =>
				createApplied({
					heldBackPaths: ["dist/old.js"],
					retryAt: Date.now() + retryAfterMs,
				}),
		});
		controller.start();
		await advance(WATCH_DEBOUNCE_MS);

		expect(prepare).toHaveBeenCalledTimes(1);

		await controller.stop();
		await advance(LONG_WAIT_MS);

		expect(prepare).toHaveBeenCalledTimes(1);
	});

	it("never plans after stop with a debounced event pending", async ({
		expect,
	}) => {
		const { controller, prepare } = createHarness();
		controller.start();
		await advance(WATCH_DEBOUNCE_MS);
		controller.notifyChange();

		await controller.stop();
		await advance(LONG_WAIT_MS);

		expect(prepare).toHaveBeenCalledTimes(1);
	});

	it("rejects the session when closing its resources fails", async ({
		expect,
	}) => {
		const closeError = new Error("watcher close failed");
		const { controller } = createHarness({
			close: () => Promise.reject(closeError),
		});
		const done = controller.done.then(
			() => ({ status: "resolved" as const }),
			(reason: unknown) => ({ reason, status: "rejected" as const }),
		);

		await expect(controller.stop()).rejects.toBe(closeError);

		await expect(done).resolves.toStrictEqual({
			reason: closeError,
			status: "rejected",
		});
	});

	it("does not apply a plan that was in flight when stop began", async ({
		expect,
	}) => {
		const gate = createGate();
		const { apply, controller } = createHarness({
			prepare: async () => {
				await gate.promise;
				return { apply: () => createApplied() };
			},
		});
		controller.start();
		await advance(WATCH_DEBOUNCE_MS);

		await controller.stop();
		gate.open();
		await advance(0);

		expect(apply).not.toHaveBeenCalled();
		expect(log).not.toHaveBeenCalled();
	});
});

interface HarnessOptions {
	applied?: () => AppliedCycle;
	close?: () => Promise<void>;
	prepare?: (
		cycleStartedAt: number,
		controller: WatchController,
	) => Promise<PreparedCycle>;
	verbose?: boolean;
}

function createApplied(overrides: Partial<AppliedCycle> = {}): AppliedCycle {
	return {
		changedFiles: false,
		heldBackPaths: [],
		report: vi.fn<() => void>(),
		retryAt: undefined,
		...overrides,
	};
}

function createGate() {
	let isOpen = false;
	let open: () => void = () => undefined;
	const promise = new Promise<void>((resolve) => {
		open = () => {
			isOpen = true;
			resolve();
		};
	});

	return { isOpen: () => isOpen, open, promise };
}

function createHarness({
	applied = () => createApplied(),
	close: closeImpl = () => Promise.resolve(),
	prepare: prepareImpl,
	verbose = false,
}: HarnessOptions = {}) {
	const apply = vi.fn<() => AppliedCycle>(applied);
	const close = vi.fn<() => Promise<void>>(closeImpl);
	const prepare = vi.fn<(cycleStartedAt: number) => Promise<PreparedCycle>>(
		(cycleStartedAt) =>
			prepareImpl === undefined
				? Promise.resolve({ apply })
				: prepareImpl(cycleStartedAt, controller).then((prepared) => ({
						apply: () => {
							prepared.apply();
							return apply();
						},
					})),
	);
	const controller: WatchController = new WatchController({
		close,
		cycle: { prepare },
		verbose,
	});

	return { apply, close, controller, prepare };
}

function createOldOutputFile(projectDir: string, fileName: string): string {
	const filePath = path.join(projectDir, "dist", fileName);
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, "stale");
	fs.utimesSync(filePath, OLD_TIME_S, OLD_TIME_S);
	return filePath;
}

function lines(spy: { mock: { calls: unknown[][] } }): string[] {
	return spy.mock.calls.map((call) => call.join(" "));
}

/**
 * Advances the fake clock in small steps, letting the real immediate tick of
 * each cycle's checkpoint and its follow-up work run after every step.
 */
async function advance(milliseconds: number): Promise<void> {
	for (let remaining = milliseconds; remaining > 0; remaining -= STEP_MS) {
		await vi.advanceTimersByTimeAsync(Math.min(remaining, STEP_MS));
		await flush();
	}
	await flush();
}

async function flush(): Promise<void> {
	for (let index = 0; index < FLUSH_ROUNDS; index++) {
		await new Promise<void>((resolve) => {
			setImmediate(resolve);
		});
	}
}
