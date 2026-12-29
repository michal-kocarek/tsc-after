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
import { formatCount, formatSeconds } from "../common/format.ts";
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

export class WatchController {
	/** Settles when the session stops; rejects when an unexpected error stops it. */
	readonly done: Promise<void>;

	private readonly close: WatchControllerOptions["close"];
	private readonly cycle: WatchControllerOptions["cycle"];
	private readonly verbose: boolean;

	private stopping: Promise<void> | undefined;
	private rejectDone: (error: unknown) => void = () => undefined;
	private resolveDone: () => void = () => undefined;

	/** Invalidates a plan when a watch event arrives during preparation. */
	private changeCounter = 0;
	private eventsPending = false;
	private firstEventAt = 0;
	private lastEventAt = 0;

	/** Consecutive cycles that changed files, used to limit rapid cycles. */
	private changingCycles = 0;
	private discardedPlans = 0;
	/** Consecutive no-change cycles started by hold-back retries. */
	private followUps = 0;

	/** Earliest retry time for a recoverable error or held-back removal. */
	private followUpAt: number | undefined;
	private throttleUntil = 0;
	private timer: NodeJS.Timeout | undefined;

	private hasFailed = false;
	private isReady = false;
	private running = false;

	private reportedFutureRetry = false;
	private reportedPending = false;
	private warnedLoop = false;
	private warnedUnsettled = false;

	constructor({ close, cycle, verbose }: WatchControllerOptions) {
		this.close = close;
		this.cycle = cycle;
		this.verbose = verbose;
		this.done = new Promise<void>((resolve, reject) => {
			this.resolveDone = resolve;
			this.rejectDone = reject;
		});
		// A rejection is delivered through `done`; don't also report it as unhandled.
		this.done.catch(() => undefined);
	}

	/** Records a change; never filters events. */
	notifyChange = (): void => {
		this.changeCounter++;
		this.noteEvent();
		this.arm();
	};

	start = (): void => {
		this.noteEvent();
		this.arm();
	};

	stop = (): Promise<void> => {
		this.stopping ??= (async () => {
			clearTimeout(this.timer);
			this.timer = undefined;
			try {
				// Preserve the callback's original unbound invocation semantics.
				const close = this.close;
				await close();
				this.resolveDone();
			} catch (error) {
				this.rejectDone(error);
				throw error;
			}
		})();
		return this.stopping;
	};

	private arm(): void {
		clearTimeout(this.timer);
		this.timer = undefined;
		if (this.isStopped() || this.running) {
			return;
		}

		let dueAt: number | undefined;
		if (this.eventsPending) {
			dueAt = Math.min(
				this.lastEventAt + WATCH_DEBOUNCE_MS,
				this.firstEventAt + WATCH_MAX_DELAY_MS,
			);
		}
		if (this.followUpAt !== undefined) {
			dueAt = Math.min(dueAt ?? this.followUpAt, this.followUpAt);
		}
		if (dueAt === undefined) {
			return;
		}

		this.timer = setTimeout(
			() => {
				this.runCycle().catch((error: unknown) => {
					this.rejectDone(error);
				});
			},
			Math.max(0, Math.max(dueAt, this.throttleUntil) - Date.now()),
		);
	}

	private endFailedCycle(error: Error): void {
		this.hasFailed = true;
		printError(error.message);
		this.followUpAt = Date.now() + WATCH_MAX_DELAY_MS;
	}

	private async fail(error: unknown): Promise<void> {
		this.rejectDone(error);
		await this.stop();
	}

	private finishAppliedCycle(
		applied: AppliedCycle,
		startedByFollowUp: boolean,
	): void {
		if (this.hasFailed) {
			process.exitCode = 0;
		}
		if (!this.isReady || this.hasFailed) {
			printStatus(`${binName}: Watching for file changes.`);
		}
		this.isReady = true;
		this.hasFailed = false;

		if (applied.changedFiles) {
			this.changingCycles++;
			if (
				this.changingCycles === WATCH_MAX_CHANGING_CYCLES &&
				!this.warnedLoop
			) {
				this.warnedLoop = true;
				printStatus(
					`${binName}: Files keep changing from cycle to cycle; running at most every ${formatSeconds(WATCH_MAX_DELAY_MS)}.`,
				);
			}
		} else {
			this.changingCycles = 0;
			this.warnedLoop = false;
		}

		this.followUps =
			startedByFollowUp && !applied.changedFiles ? this.followUps + 1 : 0;
		if (applied.heldBackPaths.length === 0) {
			this.reportedPending = false;
			this.reportedFutureRetry = false;
			this.followUps = 0;
			return;
		}
		this.scheduleFollowUp(applied);
	}

	private isStopped(): boolean {
		return this.stopping !== undefined;
	}

	private noteEvent(): void {
		const now = Date.now();
		if (!this.eventsPending) {
			this.eventsPending = true;
			this.firstEventAt = now;
		}
		this.lastEventAt = now;
	}

	private async runCycle(): Promise<void> {
		this.running = true;
		const cycleStartedAt = Date.now();
		const startedByFollowUp = !this.eventsPending;
		const counterAtStart = this.changeCounter;
		this.eventsPending = false;
		this.followUpAt = undefined;

		try {
			await this.runCycleBody(
				cycleStartedAt,
				counterAtStart,
				startedByFollowUp,
			);
		} catch (error) {
			if (!this.isStopped()) {
				await this.fail(error);
			}
		} finally {
			this.throttleUntil =
				this.discardedPlans >= WATCH_MAX_DISCARDED_PLANS ||
				this.changingCycles >= WATCH_MAX_CHANGING_CYCLES
					? cycleStartedAt + WATCH_MAX_DELAY_MS
					: 0;
			this.running = false;
			this.arm();
		}
	}

	private async runCycleBody(
		cycleStartedAt: number,
		counterAtStart: number,
		startedByFollowUp: boolean,
	): Promise<void> {
		let prepared: PreparedCycle;
		try {
			prepared = await this.cycle.prepare(cycleStartedAt);
			await new Promise<void>((resolve) => {
				setImmediate(resolve);
			});
		} catch (error) {
			if (this.isStopped() || !isRecoverableError(error)) {
				throw error;
			}
			this.endFailedCycle(error);
			return;
		}

		if (this.isStopped()) {
			return;
		}
		if (this.changeCounter !== counterAtStart) {
			this.discardedPlans++;
			if (
				this.discardedPlans === WATCH_MAX_DISCARDED_PLANS &&
				!this.warnedUnsettled
			) {
				this.warnedUnsettled = true;
				printStatus(
					`${binName}: Files keep changing while planning; retrying at most every ${formatSeconds(WATCH_MAX_DELAY_MS)}.`,
				);
			}
			return;
		}
		this.discardedPlans = 0;
		this.warnedUnsettled = false;

		let applied: AppliedCycle;
		try {
			applied = prepared.apply();
		} catch (error) {
			if (!isRecoverableError(error)) {
				throw error;
			}
			this.endFailedCycle(error);
			return;
		}

		applied.report();
		this.finishAppliedCycle(applied, startedByFollowUp);
	}

	private scheduleFollowUp({ heldBackPaths, retryAt }: AppliedCycle): void {
		if (this.followUps >= WATCH_MAX_FOLLOW_UPS) {
			if (!this.reportedPending) {
				this.reportedPending = true;
				printStatus(
					`${binName}: ${formatCount(heldBackPaths.length, { plural: "entries", singular: "entry" })} still pending removal; waiting for file changes.`,
				);
				if (this.verbose) {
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
			if (!this.reportedFutureRetry) {
				this.reportedFutureRetry = true;
				printStatus(
					`${binName}: Not retrying kept entries because their timestamps are far in the future.`,
				);
			}
			return;
		}
		this.followUpAt = retryAt;
	}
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
