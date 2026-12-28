import ts from "typescript";

/**
 * TypeScript 4.2 is the oldest supported version; earlier versions compute output
 * paths differently without `rootDir`, as verified by the test suite.
 */
export const TYPESCRIPT_4_2 = 4_002_000;
export const TYPESCRIPT_6_0 = 6_000_000;
export const TYPESCRIPT_7_0 = 7_000_000;
export const TYPESCRIPT_7_1_2 = 7_001_002;

/** Oldest Node.js release on which Chokidar's watching was verified (ADR-0004). */
export const WATCH_MIN_NODE_VERSION = 20_019_000;

export function parseVersion(version: string): number {
	const match =
		/^(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)(?:-[-.0-9A-Za-z]+)?(?:\+[-.0-9A-Za-z]+)?$/u.exec(
			version,
		);
	if (match?.groups === undefined) {
		return Number.NaN;
	}

	const { major, minor, patch } = match.groups;
	return Number(major) * 1_000_000 + Number(minor) * 1_000 + Number(patch);
}

export const typescriptVersion = parseVersion(ts.version);
