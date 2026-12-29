import type { SpawnSyncReturns } from "node:child_process";

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";

const collectorPath = fileURLToPath(
	new URL("../../scripts/collect-environment.js", import.meta.url),
);

describe("collect-environment CLI", () => {
	it("should report the default runtime when the compatibility executable is unavailable", ({
		expect,
		onTestFinished,
	}) => {
		const missingExecutable = createMissingExecutablePath(onTestFinished);
		const result = runCollector("", missingExecutable);

		expect(result.status).toBe(0);

		const nodeReport = readNodeReport(result.stdout);

		expect(nodeReport["matrixVersion"]).toBe("default");
		expect(nodeReport["runtimeVersion"]).toBe(process.version);
		expect(nodeReport["tscAfterExecutable"]).toBe(missingExecutable);
		expect(nodeReport["tscAfterVersion"]).toBe(process.version);
	});

	it("should report the selected runtime version without probing its executable", ({
		expect,
		onTestFinished,
	}) => {
		const missingExecutable = createMissingExecutablePath(onTestFinished);
		const result = runCollector("22.3.0", missingExecutable);

		expect(result.status).toBe(0);

		const nodeReport = readNodeReport(result.stdout);

		expect(nodeReport["matrixVersion"]).toBe("22.3.0");
		expect(nodeReport["runtimeVersion"]).toBe(process.version);
		expect(nodeReport["tscAfterExecutable"]).toBe(missingExecutable);
		expect(nodeReport["tscAfterVersion"]).toBe("v22.3.0");
	});
});

function createMissingExecutablePath(
	onTestFinished: (cleanup: () => void) => void,
): string {
	const tempDir = fs.mkdtempSync(
		path.join(os.tmpdir(), "tsc-after-environment-"),
	);
	onTestFinished(() => {
		fs.rmSync(tempDir, { force: true, recursive: true });
	});
	return path.join(tempDir, "missing-node");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNodeReport(stdout: string): Record<string, unknown> {
	const report: unknown = JSON.parse(stdout);
	if (!isRecord(report) || !isRecord(report["node"])) {
		throw new Error("Environment report must contain a node object.");
	}
	return report["node"];
}

function runCollector(
	expectedNodeVersion: string,
	nodeExecutable: string,
): SpawnSyncReturns<string> {
	return spawnSync(process.execPath, [collectorPath], {
		encoding: "utf8",
		env: {
			// eslint-disable-next-line n/no-process-env -- Preserve the test environment for the collector subprocess.
			...process.env,
			TSC_AFTER_EXPECTED_NODE_VERSION: expectedNodeVersion,
			TSC_AFTER_NODE_EXECUTABLE: nodeExecutable,
		},
		timeout: 10_000,
	});
}
