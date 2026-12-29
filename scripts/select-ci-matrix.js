import JSON5 from "json5";
import fs from "node:fs";

const [eventName, ...extraArguments] = process.argv.slice(2);

try {
	if (
		eventName === undefined ||
		eventName === "" ||
		extraArguments.length > 0
	) {
		throw new Error("Usage: node scripts/select-ci-matrix.js <event-name>");
	}

	let matrix;
	try {
		matrix = JSON5.parse(fs.readFileSync(0, "utf8"));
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
			".github/ci-matrix.json5 entries must define a supported os, optional non-empty node and typescript versions, and boolean saveCache, pr and prFull fields",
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

	process.stderr.write(
		`Selected ${include.length} test matrix entries for ${eventName}.\n`,
	);
	process.stdout.write(`matrix=${JSON.stringify({ include })}\n`);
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
		(!Object.hasOwn(entry, "saveCache") ||
			typeof entry.saveCache === "boolean") &&
		(!Object.hasOwn(entry, "pr") || typeof entry.pr === "boolean") &&
		(!Object.hasOwn(entry, "prFull") || typeof entry.prFull === "boolean")
	);
}
