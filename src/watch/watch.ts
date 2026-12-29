import fs from "node:fs";
import path from "node:path";

import { isNodeErrorOf, UserError } from "../common/errors.ts";
import {
	escapeControlCharacters,
	isPathInside,
	lstatIfExists,
	normalizePathForComparison,
	realpath,
} from "../common/paths.ts";

export interface Watches {
	close(): Promise<void>;
	readonly targets: readonly WatchTarget[];
}

export interface WatchHandlers {
	onChange: () => void;
	onError: (error: unknown) => void;
}

export interface WatchInputs {
	/** Each watched recursively. */
	cleanupRootPaths: readonly string[];
	/** Directory: watched recursively; file: its parent directory, non-recursively. */
	copySourcePaths: readonly string[];
	/** Project config and extended configs; a symbolic link also adds its real path's directory. */
	configFilePaths: readonly string[];
	/** Caller passes `os.homedir()`. */
	homeDirPath: string;
	/** Each file's directory, non-recursively. */
	sourceFileNames: readonly string[];
	useCaseSensitiveFileNames: boolean;
}

export interface WatchTarget {
	path: string;
	recursive: boolean;
}

type Chokidar = Awaited<ReturnType<typeof loadChokidar>>;
type FSWatcher = ReturnType<Chokidar["watch"]>;

/** Directories to which a target maps, with the names Chokidar must report. */
type Inventory = Map<string, Set<string>>;

/** Loads Chokidar only when watch mode needs it. */
export function loadChokidar() {
	return import("chokidar");
}

/** Resolves directories to watch; throws a UserError refusal for an unsafe recursive watch. */
export function resolveWatchTargets(inputs: WatchInputs): WatchTarget[] {
	const { useCaseSensitiveFileNames } = inputs;
	const candidates: WatchTarget[] = [
		...inputs.cleanupRootPaths.map((rootPath) =>
			resolveExistingTarget(rootPath, true),
		),
		...inputs.copySourcePaths.map(resolveCopySourceTarget),
		...inputs.sourceFileNames.map((fileName) =>
			resolveExistingTarget(path.dirname(fileName), false),
		),
		...inputs.configFilePaths.flatMap(resolveConfigTargets),
	];

	const byKey = new Map<string, WatchTarget>();
	for (const candidate of candidates) {
		const key = normalizePathForComparison(
			candidate.path,
			useCaseSensitiveFileNames,
		);
		const existing = byKey.get(key);
		if (existing === undefined) {
			byKey.set(key, {
				path: path.resolve(candidate.path),
				recursive: candidate.recursive,
			});
		} else if (candidate.recursive) {
			existing.recursive = true;
		}
	}

	const targets = [...byKey.values()];
	const recursiveTargets = targets.filter((target) => target.recursive);
	for (const target of recursiveTargets) {
		assertSafeRecursiveWatch(target.path, inputs);
	}

	return targets
		.filter(
			(target) =>
				!recursiveTargets.some(
					(recursiveTarget) =>
						recursiveTarget !== target &&
						isPathInside(
							recursiveTarget.path,
							target.path,
							useCaseSensitiveFileNames,
						),
				),
		)
		.map((target) => ({
			key: normalizePathForComparison(target.path, useCaseSensitiveFileNames),
			target,
		}))
		.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
		.map(({ target }) => target);
}

/** Starts watching and resolves once Chokidar is ready and the initial inventory is reconciled. */
export async function createWatches(
	targets: readonly WatchTarget[],
	handlers: WatchHandlers,
): Promise<Watches> {
	// Snapshot synchronously before Chokidar loads or starts: macOS can list a file created during startup without an event.
	const snapshot = takeInventory(targets);
	const chokidar = await loadChokidar();
	const watchers = [
		startWatcher(chokidar, targets, true, handlers),
		startWatcher(chokidar, targets, false, handlers),
	].filter((watcher) => watcher !== undefined);

	let closing: Promise<void> | undefined;
	const close = () => {
		closing ??= Promise.allSettled(
			watchers.map(({ watcher }) => watcher.close()),
		).then((results) => {
			const failure = results.find((result) => result.status === "rejected");
			if (failure?.status === "rejected") {
				throw failure.reason;
			}
		});
		return closing;
	};

	await Promise.all(watchers.map(({ ready }) => ready));

	if (!inventoriesEqual(snapshot, watchedInventory(watchers, snapshot))) {
		handlers.onChange();
	}

	return { close, targets };
}

/** Starts the replacement, waits until it is ready, then closes `current`; returns `current` unchanged when targets are equal. */
interface StartedWatcher {
	ready: Promise<void>;
	watcher: FSWatcher;
}

export async function replaceWatches(
	current: Watches,
	targets: readonly WatchTarget[],
	handlers: WatchHandlers,
): Promise<Watches> {
	if (targetsEqual(current.targets, targets)) {
		return current;
	}

	// Old and new watchers both forward events while they overlap, but the old
	// watcher may close before delivering an event, so also compare listings.
	const before = takeInventory(current.targets);
	const replacement = await createWatches(targets, handlers);
	if (!inventoriesEqual(before, takeInventory(current.targets))) {
		handlers.onChange();
	}
	try {
		await current.close();
	} catch (error) {
		try {
			await replacement.close();
		} catch (replacementError) {
			throw new AggregateError(
				[error, replacementError],
				"Failed to close current and replacement watchers.",
				{ cause: replacementError },
			);
		}
		throw error;
	}
	return replacement;
}

/** Owns active watches and their recovery after watcher errors or failed cycles. */
export class WatchLifecycle {
	private failed = false;
	private readonly lifecycleHandlers: WatchHandlers;
	private watches: undefined | Watches;

	constructor(handlers: WatchHandlers) {
		this.lifecycleHandlers = {
			onChange: handlers.onChange,
			onError: (error) => {
				this.failed = true;
				handlers.onError(error);
			},
		};
	}

	/** Installs or reconciles targets, keeping current watches until replacements are ready. */
	async install(targets: readonly WatchTarget[]): Promise<void> {
		if (this.watches === undefined) {
			this.watches = await createWatches(targets, this.lifecycleHandlers);
			return;
		}
		if (!this.failed) {
			this.watches = await replaceWatches(
				this.watches,
				targets,
				this.lifecycleHandlers,
			);
			return;
		}

		const previous = this.watches;
		this.failed = false;
		try {
			this.watches = await createWatches(targets, this.lifecycleHandlers);
		} catch (error) {
			this.failed = true;
			throw error;
		}
		await previous.close();
	}

	/** Rebuilds failed watches or lazily installs fallback targets; recovery errors are suppressed. */
	async recover(fallbackTargets: () => readonly WatchTarget[]): Promise<void> {
		try {
			await this.install(this.watches?.targets ?? fallbackTargets());
		} catch {
			// Recovery is best-effort; the original cycle error remains authoritative.
		}
	}

	/** Closes the current watches. */
	async close(): Promise<void> {
		await this.watches?.close();
	}
}

function assertSafeRecursiveWatch(
	dirPath: string,
	inputs: Pick<WatchInputs, "homeDirPath" | "useCaseSensitiveFileNames">,
): void {
	if (path.parse(dirPath).root === dirPath) {
		throw refusingRecursiveWatch(dirPath, "it is the filesystem root");
	}
	if (
		isPathInside(dirPath, inputs.homeDirPath, inputs.useCaseSensitiveFileNames)
	) {
		throw refusingRecursiveWatch(
			dirPath,
			"it is at or above the home directory",
		);
	}
}

function inventoriesEqual(a: Inventory, b: Inventory): boolean {
	if (a.size !== b.size) {
		return false;
	}
	for (const [dirPath, names] of a) {
		const otherNames = b.get(dirPath);
		if (
			otherNames?.size !== names.size ||
			[...names].some((name) => !otherNames.has(name))
		) {
			return false;
		}
	}
	return true;
}

function isDirectoryIfExists(dirPath: string): boolean {
	try {
		return lstatIfExists(dirPath)?.isDirectory() === true;
	} catch (error) {
		if (isNodeErrorOf(error, Error, "ELOOP")) {
			// Watch an accessible ancestor so replacing the loop can trigger another cycle.
			return false;
		}
		throw error;
	}
}

function readDirEntries(dirPath: string): fs.Dirent[] {
	try {
		return fs.readdirSync(dirPath, { withFileTypes: true });
	} catch {
		// A missing or unreadable directory is the same as an empty one.
		return [];
	}
}

function refusingRecursiveWatch(dirPath: string, reason: string): UserError {
	return new UserError(
		`Refusing to watch '${escapeControlCharacters(dirPath)}' recursively: ${reason}.`,
	);
}

function resolveConfigTargets(configFilePath: string): WatchTarget[] {
	const targets = [resolveExistingTarget(path.dirname(configFilePath), false)];
	let isSymbolicLink = false;
	try {
		isSymbolicLink = lstatIfExists(configFilePath)?.isSymbolicLink() === true;
	} catch (error) {
		if (!isNodeErrorOf(error, Error, "ELOOP")) {
			throw error;
		}
		// A looped config path has no additional real-path target to watch.
	}
	if (isSymbolicLink) {
		try {
			targets.push(
				resolveExistingTarget(path.dirname(realpath(configFilePath)), false),
			);
		} catch {
			// A dangling link has no real path to watch.
		}
	}
	return targets;
}

function resolveCopySourceTarget(copySourcePath: string): WatchTarget {
	return isDirectoryIfExists(copySourcePath)
		? { path: copySourcePath, recursive: true }
		: resolveExistingTarget(copySourcePath, false);
}

function resolveExistingTarget(
	targetPath: string,
	recursive: boolean,
): WatchTarget {
	if (isDirectoryIfExists(targetPath)) {
		return { path: targetPath, recursive };
	}

	let dirPath = path.dirname(targetPath);
	while (!isDirectoryIfExists(dirPath) && path.dirname(dirPath) !== dirPath) {
		dirPath = path.dirname(dirPath);
	}
	return { path: dirPath, recursive: false };
}

function startWatcher(
	chokidar: Chokidar,
	targets: readonly WatchTarget[],
	recursive: boolean,
	handlers: WatchHandlers,
): StartedWatcher | undefined {
	const paths = targets
		.filter((target) => target.recursive === recursive)
		.map((target) => target.path);
	if (paths.length === 0) {
		return undefined;
	}

	// No polling: ADR-0004 relies on Chokidar's automatic backend.
	const watcher = chokidar.watch(paths, {
		ignoreInitial: true,
		...(recursive ? {} : { depth: 0 }),
	});
	// Every event kind counts; filtering by path or origin could hide a change.
	watcher.on("all", () => {
		handlers.onChange();
	});
	watcher.on("error", handlers.onError);
	const ready = new Promise<void>((resolve) => {
		watcher.once("ready", resolve);
	});
	return { ready, watcher };
}

function takeInventory(targets: readonly WatchTarget[]): Inventory {
	const inventory: Inventory = new Map();
	const visit = (dirPath: string, recursive: boolean): void => {
		if (inventory.has(dirPath)) {
			return;
		}
		const entries = readDirEntries(dirPath);
		inventory.set(dirPath, new Set(entries.map((entry) => entry.name)));
		if (recursive) {
			for (const entry of entries) {
				// Symbolic links are skipped on both sides of the comparison.
				if (entry.isDirectory()) {
					visit(path.join(dirPath, entry.name), true);
				}
			}
		}
	};
	for (const target of targets) {
		visit(path.resolve(target.path), target.recursive);
	}
	return inventory;
}

function targetsEqual(
	a: readonly WatchTarget[],
	b: readonly WatchTarget[],
): boolean {
	return (
		a.length === b.length &&
		a.every(
			(target, index) =>
				target.path === b[index]?.path &&
				target.recursive === b[index].recursive,
		)
	);
}

/** Reads the watchers' inventory for the directories that the snapshot visited. */
function watchedInventory(
	watchers: readonly StartedWatcher[],
	snapshot: Inventory,
): Inventory {
	const inventory: Inventory = new Map();
	for (const dirPath of snapshot.keys()) {
		inventory.set(dirPath, new Set());
	}
	for (const { watcher } of watchers) {
		for (const [dirPath, names] of Object.entries(watcher.getWatched())) {
			const resolvedDirPath = path.resolve(dirPath);
			const entry = inventory.get(resolvedDirPath);
			if (entry !== undefined) {
				for (const name of names) {
					entry.add(name);
				}
			}
		}
	}
	return inventory;
}
