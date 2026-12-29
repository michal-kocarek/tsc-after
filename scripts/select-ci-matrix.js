import JSON5 from "json5";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const [eventName, matrixPathArgument, ...extraArguments] =
	process.argv.slice(2);

try {
	if (
		eventName === undefined ||
		eventName === "" ||
		extraArguments.length > 0
	) {
		throw new Error(
			"Usage: node scripts/select-ci-matrix.js <event-name> [matrix-file]",
		);
	}

	const matrixPath =
		matrixPathArgument ??
		fileURLToPath(new URL("../.github/ci-matrix.json5", import.meta.url));
	let matrix;
	try {
		matrix = JSON5.parse(fs.readFileSync(matrixPath, "utf8"));
	} catch (error) {
		throw new Error(
			`Invalid JSON5 in .github/ci-matrix.json5: ${error instanceof Error ? error.message : String(error)}`,
			{ cause: error },
		);
	}
	if (!isRecord(matrix) || !Array.isArray(matrix.include)) {
		throw new Error(".github/ci-matrix.json5 must contain an include array");
	}
	if (!matrix.include.every(isValidEntry)) {
		throw new Error(
			".github/ci-matrix.json5 entries must define a supported os, optional non-empty node and typescript versions, and boolean pr and prFull fields",
		);
	}

	const include = matrix.include
		.filter((entry) => eventName !== "pull_request" || entry.pr === true)
		.map((entry) => {
			const selectedEntry = { ...entry };
			delete selectedEntry.pr;
			return selectedEntry;
		});
	if (include.length === 0) {
		throw new Error(
			`.github/ci-matrix.json5 selected no test entries for ${eventName}.`,
		);
	}

	const outputPath = process.env.GITHUB_OUTPUT;
	if (outputPath === undefined || outputPath === "") {
		throw new Error("GITHUB_OUTPUT is required.");
	}

	fs.appendFileSync(outputPath, `matrix=${JSON.stringify({ include })}\n`);
	console.log(
		`Selected ${include.length} test matrix entries for ${eventName}.`,
	);
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
}

function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidEntry(entry) {
	return (
		isRecord(entry) &&
		(entry.os === "linux" || entry.os === "windows" || entry.os === "macos") &&
		(!Object.hasOwn(entry, "node") ||
			(typeof entry.node === "string" && entry.node !== "")) &&
		(!Object.hasOwn(entry, "typescript") ||
			(typeof entry.typescript === "string" && entry.typescript !== "")) &&
		(!Object.hasOwn(entry, "pr") || typeof entry.pr === "boolean") &&
		(!Object.hasOwn(entry, "prFull") || typeof entry.prFull === "boolean")
	);
}
