import type { SpawnSyncReturns } from "node:child_process";

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";

const selectorPath = fileURLToPath(
	new URL("../../scripts/select-ci-matrix.js", import.meta.url),
);

describe("select-ci-matrix CLI", () => {
	it("should select the PR matrix and write GitHub output", ({
		expect,
		onTestFinished,
	}) => {
		const tempDir = createTempDir(onTestFinished);
		const outputPath = path.join(tempDir, "github-output");
		const result = runSelector("pull_request", outputPath);

		expect(result.status).toBe(0);

		const output = fs.readFileSync(outputPath, "utf8");

		expect(result.stdout).toContain(
			"Selected 5 test matrix entries for pull_request.",
		);
		expect(output.startsWith("matrix=")).toBe(true);
		expect(JSON.parse(output.slice("matrix=".length))).toStrictEqual({
			include: [
				{ os: "linux" },
				{ os: "windows" },
				{ node: "16.19.0", os: "linux", typescript: "4.2.4" },
				{ os: "linux", prFull: true, typescript: "7.1.2" },
				{ os: "windows", typescript: "7.1.2" },
			],
		});
	});

	it("should select the full matrix for non-PR events", ({
		expect,
		onTestFinished,
	}) => {
		const tempDir = createTempDir(onTestFinished);
		const outputPath = path.join(tempDir, "github-output");
		const result = runSelector("push", outputPath);

		expect(result.status).toBe(0);

		const output = fs.readFileSync(outputPath, "utf8");

		expect(result.stdout).toContain(
			"Selected 15 test matrix entries for push.",
		);
		expect(output.startsWith("matrix=")).toBe(true);
		expect(JSON.parse(output.slice("matrix=".length))).toStrictEqual({
			include: [
				{ os: "linux" },
				{ os: "windows" },
				{ node: "20.19.0", os: "macos" },
				{ node: "16.19.0", os: "linux" },
				{ node: "18.11.0", os: "linux" },
				{ node: "20.0.0", os: "linux" },
				{ node: "22.0.0", os: "linux" },
				{ node: "24.0.0", os: "linux" },
				{ node: "26.0.0", os: "linux" },
				{ node: "16.19.0", os: "linux", typescript: "4.2.4" },
				{ node: "20.19.0", os: "linux", typescript: "4.2.4" },
				{ node: "20.19.0", os: "linux", typescript: "7.1.2" },
				{ node: "22.3.0", os: "linux", typescript: "7.1.2" },
				{ os: "linux", prFull: true, typescript: "7.1.2" },
				{ os: "windows", typescript: "7.1.2" },
			],
		});
	});

	it.for([
		{
			errorMessage: "Invalid JSON5",
			eventName: "push",
			matrix: "{include: [}",
			name: "malformed JSON5",
		},
		{
			errorMessage: "must contain an include array",
			eventName: "push",
			matrix: "{}",
			name: "missing include array",
		},
		{
			errorMessage: "entries must define",
			eventName: "pull_request",
			matrix:
				'{include: [{os: "linux", pr: false}, {os: "freebsd", pr: true}]}',
			name: "invalid unselected entry",
		},
		{
			errorMessage: "entries must define",
			eventName: "push",
			matrix: '{include: [{os: "linux", pr: true, prFull: "true"}]}',
			name: "invalid full-suite PR marker",
		},
		{
			errorMessage: "selected no test entries for pull_request",
			eventName: "pull_request",
			matrix: '{include: [{os: "linux"}]}',
			name: "empty PR selection",
		},
	])(
		"should reject $name",
		({ errorMessage, eventName, matrix }, { expect, onTestFinished }) => {
			const tempDir = createTempDir(onTestFinished);
			const matrixPath = path.join(tempDir, "ci-matrix.json5");
			const outputPath = path.join(tempDir, "github-output");
			fs.writeFileSync(matrixPath, matrix);

			const result = runSelector(eventName, outputPath, matrixPath);

			expect(result.status).not.toBe(0);

			expect(result.stderr).toContain(errorMessage);

			expect(fs.existsSync(outputPath)).toBe(false);
		},
	);
});

function createTempDir(onTestFinished: (cleanup: () => void) => void): string {
	const tempDir = fs.mkdtempSync(
		path.join(os.tmpdir(), "tsc-after-ci-matrix-"),
	);
	onTestFinished(() => {
		fs.rmSync(tempDir, { force: true, recursive: true });
	});
	return tempDir;
}

function runSelector(
	eventName: string,
	outputPath: string,
	matrixPath?: string,
): SpawnSyncReturns<string> {
	const args = [selectorPath, eventName];
	if (matrixPath !== undefined) {
		args.push(matrixPath);
	}

	return spawnSync(process.execPath, args, {
		encoding: "utf8",
		// eslint-disable-next-line n/no-process-env -- Preserve the test environment for the selector subprocess.
		env: { ...process.env, GITHUB_OUTPUT: outputPath },
		timeout: 10_000,
	});
}
