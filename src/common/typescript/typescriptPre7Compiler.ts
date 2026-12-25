import path from "node:path";
import ts from "typescript";

import type { Compiler, ParsedProject } from "./compiler.ts";

import { UserError } from "../errors.ts";
import { isPathInside } from "../paths.ts";
import { TYPESCRIPT_6_0, typescriptVersion } from "./version.ts";

type ConfigFileMetadata = Pick<
	ts.TsConfigSourceFile,
	"extendedSourceFiles" | "fileName"
>;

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
		const rootDirSourceFileNames = sourceFiles
			.filter((sourceFile) => !sourceFile.isDeclarationFile)
			.map((sourceFile) => sourceFile.fileName);
		const rootDir =
			parsedCommandLine.options.rootDir ??
			(typescriptVersion >= TYPESCRIPT_6_0
				? path.dirname(configFilePath)
				: (getProgramCommonSourceDirectory(program) ??
					this.getCommonSourceDirectory(
						rootDirSourceFileNames,
						this.useCaseSensitiveFileNames,
					)));

		return {
			extendedConfigFilePaths: getExtendedConfigFilePaths(parsedCommandLine),
			getOutputPaths: () =>
				this.getOutputPaths(parsedCommandLine, sourceFileNames),
			options: parsedCommandLine.options,
			rootDir: path.resolve(path.dirname(configFilePath), rootDir),
			sourceFileNames,
		};
	}

	private getCommonSourceDirectory(
		fileNames: string[],
		useCaseSensitiveFileNames: boolean,
	): string {
		if (fileNames.length === 0) {
			return ts.sys.getCurrentDirectory();
		}

		const firstFileName = fileNames[0];
		if (firstFileName === undefined) {
			return ts.sys.getCurrentDirectory();
		}
		let commonDir = path.resolve(path.dirname(firstFileName));
		for (const fileName of fileNames.slice(1)) {
			const sourceDir = path.dirname(fileName);
			while (!isPathInside(commonDir, sourceDir, useCaseSensitiveFileNames)) {
				const parentDir = path.dirname(commonDir);
				if (parentDir === commonDir) {
					return ts.sys.getCurrentDirectory();
				}
				commonDir = parentDir;
			}
		}

		return commonDir;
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
		const tsBuildInfoFile = ts.getTsBuildInfoEmitOutputFilePath(
			parsedCommandLine.options,
		);
		if (tsBuildInfoFile !== undefined) {
			outputPaths.add(tsBuildInfoFile);
		}

		return outputPaths;
	}
}

function getExtendedConfigFilePaths(
	parsedCommandLine: ts.ParsedCommandLine,
): string[] {
	const configFile = parsedCommandLine.options["configFile"];
	return isConfigFileMetadata(configFile)
		? (configFile.extendedSourceFiles ?? [])
		: [];
}

function getProgramCommonSourceDirectory(
	program: ts.Program,
): string | undefined {
	const method: unknown = Reflect.get(program, "getCommonSourceDirectory");
	if (typeof method !== "function") {
		return undefined;
	}

	const rootDir: unknown = Reflect.apply(method, program, []);
	return typeof rootDir === "string" ? rootDir : undefined;
}

function isConfigFileMetadata(value: unknown): value is ConfigFileMetadata {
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

function isDeclarationFileName(fileName: string): boolean {
	return (
		fileName.endsWith(".d.ts") ||
		fileName.endsWith(".d.mts") ||
		fileName.endsWith(".d.cts")
	);
}

function parseCommandLine(configFilePath: string): ts.ParsedCommandLine {
	const formatHost: ts.FormatDiagnosticsHost = {
		getCanonicalFileName: (fileName) => fileName,
		getCurrentDirectory: () => process.cwd(),
		getNewLine: () => ts.sys.newLine,
	};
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

	const configFileOption = parsedCommandLine.options["configFile"];
	const configFile = isConfigFileMetadata(configFileOption)
		? configFileOption
		: undefined;
	for (const filePath of configFile?.extendedSourceFiles ?? []) {
		checkConfigFile(filePath);
	}

	return parsedCommandLine;
}
