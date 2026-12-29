import path from "node:path";
import ts from "typescript";

import type { Compiler, ParsedProject } from "./compiler.ts";

import { UserError } from "../errors.ts";
import {
	type ConfigFileMetadata,
	getProgramCommonSourceDirectory,
	isConfigFileMetadata,
} from "./typescriptPre7Helpers.ts";
import { TYPESCRIPT_6_0, typescriptVersion } from "./version.ts";

type ParsedCommandLine = ts.ParsedCommandLine & {
	configFile: ConfigFileMetadata;
};

const CONFIG_FILE_METADATA_ERROR =
	"Cannot read the TypeScript config file metadata from the parsed command line.";

/** Uses the `typescript` API for TypeScript 4.2 through 6.x. */
export class TypeScriptPre7Compiler implements Compiler {
	readonly useCaseSensitiveFileNames: boolean;

	constructor() {
		this.useCaseSensitiveFileNames = ts.sys.useCaseSensitiveFileNames;
	}

	close(): void {
		// The TypeScript API has no resources to dispose.
	}

	parseProject(configFilePath: string): ParsedProject {
		const parsedCommandLine = parseCommandLine(configFilePath);
		const program = ts.createProgram(
			parsedCommandLine.fileNames,
			parsedCommandLine.options,
		);
		const sourceFiles = program
			.getSourceFiles()
			.filter(
				(sourceFile) =>
					!program.isSourceFileDefaultLibrary(sourceFile) &&
					!program.isSourceFileFromExternalLibrary(sourceFile),
			);
		const sourceFileNames = sourceFiles.map(
			(sourceFile) => sourceFile.fileName,
		);
		const rootDir = this.getRootDir(parsedCommandLine, configFilePath, program);

		return {
			extendedConfigFilePaths:
				parsedCommandLine.configFile.extendedSourceFiles ?? [],
			getOutputPaths: () =>
				this.getOutputPaths(parsedCommandLine, sourceFileNames),
			options: parsedCommandLine.options,
			rootDir: path.resolve(path.dirname(configFilePath), rootDir),
			sourceFileNames,
		};
	}

	private getOutputPaths(
		parsedCommandLine: ts.ParsedCommandLine,
		sourceFileNames: string[],
	): Set<string> {
		const emittableFileNames = sourceFileNames.filter(
			(fileName) => !isDeclarationFileName(fileName),
		);
		const outputCommandLine = {
			...parsedCommandLine,
			fileNames: emittableFileNames,
		};
		const outputPaths = new Set<string>();
		for (const fileName of emittableFileNames) {
			for (const outputPath of ts.getOutputFileNames(
				outputCommandLine,
				fileName,
				!this.useCaseSensitiveFileNames,
			)) {
				outputPaths.add(outputPath);
			}
		}
		const buildInfoFilePath = ts.getTsBuildInfoEmitOutputFilePath(
			parsedCommandLine.options,
		);
		if (buildInfoFilePath !== undefined) {
			outputPaths.add(buildInfoFilePath);
		}

		return outputPaths;
	}

	private getRootDir(
		parsedCommandLine: ts.ParsedCommandLine,
		configFilePath: string,
		program: ts.Program,
	) {
		// TypeScript 6 defaults rootDir to the tsconfig directory; earlier versions
		// infer the common source directory unless composite is enabled.
		// Ref: https://www.typescriptlang.org/docs/handbook/release-notes/typescript-6-0.html#rootdir-now-defaults-to-

		if (parsedCommandLine.options.rootDir !== undefined) {
			return parsedCommandLine.options.rootDir;
		}

		if (typescriptVersion >= TYPESCRIPT_6_0) {
			return path.dirname(configFilePath);
		}

		return getProgramCommonSourceDirectory(program);
	}
}

function isDeclarationFileName(fileName: string): boolean {
	return (
		fileName.endsWith(".d.ts") ||
		fileName.endsWith(".d.mts") ||
		fileName.endsWith(".d.cts")
	);
}

function parseCommandLine(configFilePath: string): ParsedCommandLine {
	const formatHost = {
		getCanonicalFileName: (fileName) => fileName,
		getCurrentDirectory: () => process.cwd(),
		getNewLine: () => ts.sys.newLine,
	} satisfies ts.FormatDiagnosticsHost;
	const checkConfigFile = (filePath: string) => {
		// Before TS 7, a backslash path makes readConfigFile fail a debug assertion
		// on Windows instead of reporting the diagnostic; TS 7 accepts both forms.
		const config = ts.readConfigFile(filePath.replaceAll("\\", "/"), (name) =>
			ts.sys.readFile(name),
		);
		if (config.error !== undefined) {
			throw new UserError(
				ts.formatDiagnostics([config.error], formatHost).trimEnd(),
			);
		}
	};
	checkConfigFile(configFilePath);
	const parsedCommandLine = ts.getParsedCommandLineOfConfigFile(
		configFilePath,
		undefined,
		{
			...ts.sys,
			onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
				throw new UserError(
					ts.formatDiagnostics([diagnostic], formatHost).trimEnd(),
				);
			},
		},
	);

	if (parsedCommandLine === undefined) {
		throw new UserError("Could not read tsconfig.json.");
	}

	if (parsedCommandLine.errors.length > 0) {
		throw new UserError(
			ts.formatDiagnostics(parsedCommandLine.errors, formatHost).trimEnd(),
		);
	}

	// `CompilerOptions.configFile` is internal but present in every supported pre-7
	// release; `TsConfigSourceFile.extendedSourceFiles` is declared.
	const configFile = parsedCommandLine.options["configFile"];
	if (!isConfigFileMetadata(configFile)) {
		throw new UserError(CONFIG_FILE_METADATA_ERROR);
	}

	for (const filePath of configFile.extendedSourceFiles ?? []) {
		checkConfigFile(filePath);
	}

	return { ...parsedCommandLine, configFile };
}
