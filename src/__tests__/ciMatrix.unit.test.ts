import type { SpawnSyncReturns } from "node:child_process";

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";

const selectorPath = fileURLToPath(
	new URL("../../scripts/select-ci-matrix.js", import.meta.url),
);
const matrixJson5 = fs.readFileSync(
	new URL("../../.github/ci-matrix.json5", import.meta.url),
	"utf8",
);

describe("select-ci-matrix CLI", () => {
	it("should select the PR matrix", ({ expect }) => {
		const result = runSelector("pull_request", matrixJson5);

		expect(result.status).toBe(0);
		expect(result.stderr).toContain(
			"Selected 7 test matrix entries for pull_request.",
		);
		expect(result.stdout.startsWith("matrix=")).toBe(true);
		expect(JSON.parse(result.stdout.slice("matrix=".length))).toStrictEqual({
			include: [
				{ os: "linux" },
				{ os: "windows", saveCache: true },
				{ node: "20.19.0", os: "macos", saveCache: true },
				{ os: "macos", typescript: "7.1.2" },
				{ node: "16.19.0", os: "linux", typescript: "4.2.4" },
				{ os: "linux", prFull: true, typescript: "7.1.2" },
				{ os: "windows", typescript: "7.1.2" },
			],
		});
	});

	it("should select the full matrix for non-PR events", ({ expect }) => {
		const result = runSelector("push", matrixJson5);

		expect(result.status).toBe(0);
		expect(result.stderr).toContain(
			"Selected 16 test matrix entries for push.",
		);
		expect(result.stdout.startsWith("matrix=")).toBe(true);
		expect(JSON.parse(result.stdout.slice("matrix=".length))).toStrictEqual({
			include: [
				{ os: "linux" },
				{ os: "windows", saveCache: true },
				{ node: "20.19.0", os: "macos", saveCache: true },
				{ os: "macos", typescript: "7.1.2" },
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
			errorMessage: "entries must define",
			eventName: "push",
			matrix: '{include: [{os: "linux", saveCache: "true"}]}',
			name: "invalid cache writer marker",
		},
		{
			errorMessage: "selected no test entries for pull_request",
			eventName: "pull_request",
			matrix: '{include: [{os: "linux"}]}',
			name: "empty PR selection",
		},
	])(
		"should reject $name",
		({ errorMessage, eventName, matrix }, { expect }) => {
			const result = runSelector(eventName, matrix);

			expect(result.status).not.toBe(0);
			expect(result.stderr).toContain(errorMessage);
			expect(result.stdout).toBe("");
		},
	);
});

function runSelector(
	eventName: string,
	matrixInput: string,
): SpawnSyncReturns<string> {
	return spawnSync(process.execPath, [selectorPath, eventName], {
		encoding: "utf8",
		input: matrixInput,
		timeout: 10_000,
	});
}
