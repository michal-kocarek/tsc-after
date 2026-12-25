import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const C_TIME_MARGIN_MS = 1_000;
const CONTROL_AGE_MS = C_TIME_MARGIN_MS + 2_100;

const tempDir = fs.mkdtempSync(
	path.join(os.tmpdir(), "tsc-after-ctime-prototype-"),
);
let oldMtimeFileDescriptor;

try {
	const unchangedPath = path.join(tempDir, "unchanged.ts");
	const writtenPath = path.join(tempDir, "written.ts");
	const moveSourcePath = path.join(tempDir, "move-source.ts");
	const atomicPath = path.join(tempDir, "atomic.ts");
	const oldMtimePath = path.join(tempDir, "old-mtime.ts");
	const initialContent = "export const value = 1;\n";

	for (const filePath of [
		unchangedPath,
		writtenPath,
		moveSourcePath,
		atomicPath,
		oldMtimePath,
	]) {
		fs.writeFileSync(filePath, initialContent);
	}

	oldMtimeFileDescriptor = fs.openSync(oldMtimePath, "r+");
	const oldMtime = fs.fstatSync(oldMtimeFileDescriptor).mtime;
	fs.futimesSync(oldMtimeFileDescriptor, oldMtime, oldMtime);
	await delay(CONTROL_AGE_MS);

	const firstPlannedAt = Date.now();
	const threshold = firstPlannedAt - C_TIME_MARGIN_MS;
	const results = [];

	function measure(name, filePath, expectedFresh, details = {}) {
		const stats = fs.lstatSync(filePath);
		const fresh = stats.ctimeMs >= threshold;
		results.push({
			name,
			path: path.basename(filePath),
			ctimeMs: stats.ctimeMs,
			mtimeMs: stats.mtimeMs,
			expectedFresh,
			fresh,
			...details,
		});
	}

	measure("unchanged old candidate", unchangedPath, false);

	const createdPath = path.join(tempDir, "created.ts");
	fs.writeFileSync(createdPath, initialContent);
	measure("created after first plan", createdPath, true);

	fs.writeFileSync(writtenPath, "export const value = 2;\n");
	measure("written after first plan", writtenPath, true);

	const moveSourceCtimeMs = fs.lstatSync(moveSourcePath).ctimeMs;
	const movedPath = path.join(tempDir, "moved.ts");
	fs.renameSync(moveSourcePath, movedPath);
	measure("older file moved into place", movedPath, true, {
		ctimeBeforeMoveMs: moveSourceCtimeMs,
	});

	const atomicTempPath = path.join(tempDir, "atomic.ts.tmp");
	fs.writeFileSync(atomicTempPath, "export const value = 3;\n");
	fs.renameSync(atomicTempPath, atomicPath);
	measure("atomic replacement", atomicPath, true);

	fs.ftruncateSync(oldMtimeFileDescriptor, 0);
	fs.writeSync(oldMtimeFileDescriptor, "export const value = 4;\n", 0, "utf8");
	fs.futimesSync(oldMtimeFileDescriptor, oldMtime, oldMtime);
	measure("written with old mtime restored", oldMtimePath, true, {
		mtimeIsBeforeThreshold: fs.lstatSync(oldMtimePath).mtimeMs < threshold,
	});

	const report = {
		node: process.version,
		platform: process.platform,
		firstPlannedAtMs: firstPlannedAt,
		ctimeMarginMs: C_TIME_MARGIN_MS,
		thresholdMs: threshold,
		results,
	};
	console.log(JSON.stringify(report, null, 2));

	assert.deepEqual(
		results
			.filter(({ fresh, expectedFresh }) => fresh !== expectedFresh)
			.map(({ name, fresh, expectedFresh }) => ({
				name,
				fresh,
				expectedFresh,
			})),
		[],
		"candidate ctimeMs must identify changes since first planning without holding back an unchanged old candidate",
	);
	assert.ok(
		results.find(({ name }) => name === "written with old mtime restored")
			?.mtimeIsBeforeThreshold,
		"the old-mtime case must remain old by mtime while ctime detects the write",
	);
} finally {
	if (oldMtimeFileDescriptor !== undefined) {
		fs.closeSync(oldMtimeFileDescriptor);
	}
	fs.rmSync(tempDir, { recursive: true, force: true });
}
