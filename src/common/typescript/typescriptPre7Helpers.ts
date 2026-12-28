import type ts from "typescript";

import { UserError } from "../errors.ts";

export type ConfigFileMetadata = Pick<
	ts.TsConfigSourceFile,
	"extendedSourceFiles" | "fileName"
>;

const COMMON_SOURCE_DIRECTORY_ERROR =
	"Cannot determine the effective rootDir because TypeScript's Program.getCommonSourceDirectory method is unavailable or returned a non-string value.";

/**
 * Call private `getCommonSourceDirectory` method on TypeScript program instance.
 */
export function getProgramCommonSourceDirectory(program: ts.Program): string {
	// Method is present in our supported TS version range, despite being private.
	// Verify in call-time as well that it exists and returns string.

	if (!hasTsProgramGetCommonSourceDirectoryMethod(program)) {
		throw new UserError(COMMON_SOURCE_DIRECTORY_ERROR);
	}

	const rootDir: unknown = program.getCommonSourceDirectory();
	if (typeof rootDir !== "string") {
		throw new UserError(COMMON_SOURCE_DIRECTORY_ERROR);
	}

	return rootDir;
}

/**
 * Check whether a value has the shape of TypeScript config file metadata.
 */
export function isConfigFileMetadata(
	value: unknown,
): value is ConfigFileMetadata {
	if (
		typeof value !== "object" ||
		value === null ||
		!("fileName" in value) ||
		typeof value.fileName !== "string"
	) {
		return false;
	}

	if (
		"extendedSourceFiles" in value &&
		value.extendedSourceFiles !== undefined
	) {
		return (
			Array.isArray(value.extendedSourceFiles) &&
			value.extendedSourceFiles.every(
				(fileName: unknown) => typeof fileName === "string",
			)
		);
	}

	return true;
}

function hasTsProgramGetCommonSourceDirectoryMethod(
	program: ts.Program,
): program is ts.Program & { getCommonSourceDirectory: () => unknown } {
	return (
		"getCommonSourceDirectory" in program &&
		typeof program.getCommonSourceDirectory === "function"
	);
}
