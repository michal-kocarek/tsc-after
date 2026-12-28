import { readFileSync } from "node:fs";
import ts from "typescript";

import { binName } from "../common/constants.ts";
import { print } from "../common/util.ts";

export function version() {
	print(
		`${binName}/${getPackageVersion()} ${process.platform}-${process.arch} node-${process.versions.node} typescript-${ts.version}`,
	);
}

function getPackageVersion(): string {
	const packageJson: unknown = JSON.parse(
		readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
	);

	if (
		typeof packageJson !== "object" ||
		packageJson === null ||
		!("version" in packageJson)
	) {
		throw new Error("package.json: version must be a non-empty string.");
	}

	const packageVersion = packageJson.version;

	if (typeof packageVersion !== "string" || packageVersion.length === 0) {
		throw new Error("package.json: version must be a non-empty string.");
	}

	return packageVersion;
}
