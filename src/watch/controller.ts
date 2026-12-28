import {
	binName,
	WATCH_DEBOUNCE_MS,
	WATCH_MAX_CHANGING_CYCLES,
	WATCH_MAX_DELAY_MS,
	WATCH_MAX_DISCARDED_PLANS,
	WATCH_MAX_FOLLOW_UPS,
	WATCH_MAX_FUTURE_SKEW_MS,
} from "../common/constants.ts";
import { isNodeErrorOf, UserError } from "../common/errors.ts";
import { print, printError, printStatus } from "../common/util.ts";

const RECOVERABLE_ERROR_CODES = ["ENOENT", "ENOTEMPTY", "EBUSY"] as const;
const WINDOWS_ONLY_ERROR_CODE = "EPERM";

/** A planned cycle that has not changed anything yet. */
export interface PreparedCycle {
	/** Applies the plan synchronously; prints nothing. */
	apply(): AppliedCycle;
}

/** A cycle that changed what it could; `report` prints its buffered output. */
export interface AppliedCycle {
	changedFiles: boolean;
	/** Display paths of entries kept by a hold-back. */
	heldBackPaths: readonly string[];
	report(): void;
	/** Earliest time a hold-back can clear. */
	retryAt: number | undefined;
}

export interface WatchController {
	/** Settles when the session stops; rejects when an unexpected error stops it. */
	readonly done: Promise<void>;
	/** Records a change; never filters events. */
	notifyChange(): void;
	start(): void;
	stop(): Promise<void>;
}

export interface WatchControllerOptions {
	/** Releases watches and the compiler. */
	close: () => Promise<void>;
	cycle: WatchCycle;
	verbose: boolean;
}

interface WatchCycle {
	/** Loads the project, updates the watches, and plans; may throw. */
	prepare(cycleStartedAt: number): Promise<PreparedCycle>;
}

export function createWatchController({
	close,
	cycle,
	verbose,
}: WatchControllerOptions): WatchController {
	let resolveDone: () => void = () => undefined;
	let rejectDone: (error: unknown) => void = () => undefined;
	const done = new Promise<void>((resolve, reject) => {
		resolveDone = resolve;
		rejectDone = reject;
	});
	// A rejection is delivered through `done`; don't also report it as unhandled.
	done.catch(() => undefined);

	let changeCounter = 0;
	let eventsPending = false;
	let firstEventAt = 0;
	let lastEventAt = 0;
	let followUpAt: number | undefined;
	let throttleUntil = 0;
	let timer: NodeJS.Timeout | undefined;
	let running = false;
	let stopping: Promise<void> | undefined;

	let discardedPlans = 0;
	let changingCycles = 0;
	let followUps = 0;
	let hasFailed = false;
	let isReady = false;
	let warnedUnsettled = false;
	let warnedLoop = false;
	let reportedPending = false;
	let reportedFutureRetry = false;

	const isStopped = () => stopping !== undefined;

	function arm(): void {
		clearTimeout(timer);
		timer = undefined;
		if (isStopped() || running) {
			return;
		}

		let dueAt: number | undefined;
		if (eventsPending) {
			dueAt = Math.min(
				lastEventAt + WATCH_DEBOUNCE_MS,
				firstEventAt + WATCH_MAX_DELAY_MS,
			);
		}
		if (followUpAt !== undefined) {
			dueAt = Math.min(dueAt ?? followUpAt, followUpAt);
		}
		if (dueAt === undefined) {
			return;
		}

		timer = setTimeout(
			() => {
				runCycle().catch((error: unknown) => {
					rejectDone(error);
				});
			},
			Math.max(0, Math.max(dueAt, throttleUntil) - Date.now()),
		);
	}

	function noteEvent(): void {
		const now = Date.now();
		if (!eventsPending) {
			eventsPending = true;
			firstEventAt = now;
		}
		lastEventAt = now;
	}

	async function runCycle(): Promise<void> {
		running = true;
		const cycleStartedAt = Date.now();
		const startedByFollowUp = !eventsPending;
		const counterAtStart = changeCounter;
		eventsPending = false;
		followUpAt = undefined;

		try {
			await runCycleBody(cycleStartedAt, counterAtStart, startedByFollowUp);
		} catch (error) {
			if (!isStopped()) {
				await fail(error);
			}
		} finally {
			throttleUntil =
				discardedPlans >= WATCH_MAX_DISCARDED_PLANS ||
				changingCycles >= WATCH_MAX_CHANGING_CYCLES
					? cycleStartedAt + WATCH_MAX_DELAY_MS
					: 0;
			running = false;
			arm();
		}
	}

	async function runCycleBody(
		cycleStartedAt: number,
		counterAtStart: number,
		startedByFollowUp: boolean,
	): Promise<void> {
		let prepared: PreparedCycle;
		try {
			prepared = await cycle.prepare(cycleStartedAt);
			await new Promise<void>((resolve) => {
				setImmediate(resolve);
			});
		} catch (error) {
			if (isStopped() || !isRecoverableError(error)) {
				throw error;
			}
			endFailedCycle(error);
			return;
		}

		if (isStopped()) {
			return;
		}
		if (changeCounter !== counterAtStart) {
			discardedPlans++;
			if (discardedPlans === WATCH_MAX_DISCARDED_PLANS && !warnedUnsettled) {
				warnedUnsettled = true;
				printStatus(
					`${binName}: Files keep changing while planning; retrying at most every ${formatSeconds(WATCH_MAX_DELAY_MS)}.`,
				);
			}
			return;
		}
		discardedPlans = 0;
		warnedUnsettled = false;

		let applied: AppliedCycle;
		try {
			applied = prepared.apply();
		} catch (error) {
			if (!isRecoverableError(error)) {
				throw error;
			}
			endFailedCycle(error);
			return;
		}

		applied.report();
		finishAppliedCycle(applied, startedByFollowUp);
	}

	function endFailedCycle(error: Error): void {
		hasFailed = true;
		printError(error.message);
		followUpAt = Date.now() + WATCH_MAX_DELAY_MS;
	}

	function finishAppliedCycle(
		applied: AppliedCycle,
		startedByFollowUp: boolean,
	): void {
		if (hasFailed) {
			process.exitCode = 0;
		}
		if (!isReady || hasFailed) {
			printStatus(`${binName}: Watching for file changes.`);
		}
		isReady = true;
		hasFailed = false;

		if (applied.changedFiles) {
			changingCycles++;
			if (changingCycles === WATCH_MAX_CHANGING_CYCLES && !warnedLoop) {
				warnedLoop = true;
				printStatus(
					`${binName}: Files keep changing from cycle to cycle; running at most every ${formatSeconds(WATCH_MAX_DELAY_MS)}.`,
				);
			}
		} else {
			changingCycles = 0;
			warnedLoop = false;
		}

		followUps = startedByFollowUp && !applied.changedFiles ? followUps + 1 : 0;
		if (applied.heldBackPaths.length === 0) {
			reportedPending = false;
			reportedFutureRetry = false;
			followUps = 0;
			return;
		}
		scheduleFollowUp(applied);
	}

	function scheduleFollowUp({ heldBackPaths, retryAt }: AppliedCycle): void {
		if (followUps >= WATCH_MAX_FOLLOW_UPS) {
			if (!reportedPending) {
				reportedPending = true;
				printStatus(
					`${binName}: ${formatCount(heldBackPaths.length)} still pending removal; waiting for file changes.`,
				);
				if (verbose) {
					for (const heldBackPath of heldBackPaths) {
						print(`Pending: ${heldBackPath}`);
					}
				}
			}
			return;
		}
		if (retryAt === undefined) {
			return;
		}
		if (retryAt - Date.now() > WATCH_MAX_FUTURE_SKEW_MS) {
			if (!reportedFutureRetry) {
				reportedFutureRetry = true;
				printStatus(
					`${binName}: Not retrying kept entries because their timestamps are far in the future.`,
				);
			}
			return;
		}
		followUpAt = retryAt;
	}

	async function fail(error: unknown): Promise<void> {
		rejectDone(error);
		await stop();
	}

	function stop(): Promise<void> {
		stopping ??= (async () => {
			clearTimeout(timer);
			timer = undefined;
			try {
				await close();
				resolveDone();
			} catch (error) {
				rejectDone(error);
				throw error;
			}
		})();
		return stopping;
	}

	return {
		done,
		notifyChange() {
			changeCounter++;
			noteEvent();
			arm();
		},
		start() {
			noteEvent();
			arm();
		},
		stop,
	};
}

function formatCount(count: number): string {
	return `${count.toFixed()} ${count === 1 ? "entry" : "entries"}`;
}

function formatSeconds(milliseconds: number): string {
	const seconds = milliseconds / 1000;
	return `${seconds.toString()} ${seconds === 1 ? "second" : "seconds"}`;
}

function isRecoverableError(error: unknown): error is Error {
	if (error instanceof UserError) {
		return true;
	}
	const codes: readonly string[] =
		process.platform === "win32"
			? [...RECOVERABLE_ERROR_CODES, WINDOWS_ONLY_ERROR_CODE]
			: RECOVERABLE_ERROR_CODES;

	return codes.some((code) => isNodeErrorOf(error, Error, code));
}
