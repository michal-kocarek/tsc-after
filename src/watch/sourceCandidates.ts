import path from "node:path";

import type { Project } from "../common/project.ts";

import { isPathInside } from "../common/paths.ts";

export interface SourceCandidateOptions {
	/** Directory of the project's config file. */
	configDirPath: string;
	/** Absolute paths of every output directory (`outDir` and `declarationDir`, when set). */
	outputDirPaths: readonly string[];
	/** Effective `rootDir` (absolute). */
	rootDir: string;
	useCaseSensitiveFileNames: boolean;
}

/** Lists `outDir` and `declarationDir` (when set), nested or not. */
export function getOutputDirPaths({
	declarationDir,
	outDir,
}: Pick<Project, "declarationDir" | "outDir">): string[] {
	return declarationDir === undefined ? [outDir] : [outDir, declarationDir];
}

const SOURCE_MAP_EXTENSION = ".map";

/** Output extensions, longest first so `.d.ts` wins over shorter matches. */
const OUTPUT_EXTENSIONS = [
	".d.ts",
	".d.mts",
	".d.cts",
	".js",
	".mjs",
	".cjs",
	".jsx",
	".json",
].flatMap((extension) => [extension + SOURCE_MAP_EXTENSION, extension]);

const SOURCE_EXTENSIONS = [
	".ts",
	".tsx",
	".mts",
	".cts",
	".js",
	".jsx",
	".mjs",
	".cjs",
	".json",
];

/** Matches `x.d.css.ts`, an `allowArbitraryExtensions` declaration of `x.css`. */
const ARBITRARY_EXTENSION_DECLARATION =
	/^(?<stem>.*)\.d(?<extension>\.[^./\\]+)\.[cm]?ts$/u;

function getStemCandidates(relativePath: string): string[] {
	const outputExtension = OUTPUT_EXTENSIONS.find((extension) =>
		relativePath.endsWith(extension),
	);

	if (outputExtension === undefined) {
		const { extension, stem } =
			ARBITRARY_EXTENSION_DECLARATION.exec(relativePath)?.groups ?? {};
		return stem === undefined || extension === undefined
			? [relativePath]
			: [relativePath, stem + extension];
	}

	const stem = relativePath.slice(0, -outputExtension.length);
	return [...SOURCE_EXTENSIONS.map((extension) => stem + extension), stem];
}

/** Lists the files that could produce `outputPath`, whether or not they exist. */
export function getSourceCandidatePaths(
	outputPath: string,
	options: SourceCandidateOptions,
): string[] {
	const containingDirPaths = options.outputDirPaths.filter((dirPath) =>
		isPathInside(dirPath, outputPath, options.useCaseSensitiveFileNames),
	);
	// Extra candidates only hold a removal back, so when no directory contains
	// the output, map it relative to all of them.
	const mappedDirPaths =
		containingDirPaths.length === 0
			? options.outputDirPaths
			: containingDirPaths;
	const stemCandidates = mappedDirPaths.flatMap((dirPath) =>
		getStemCandidates(path.relative(dirPath, outputPath)),
	);
	const basePaths = [options.rootDir, options.configDirPath];

	return [
		...new Set(
			basePaths.flatMap((basePath) =>
				stemCandidates.map((candidate) => path.join(basePath, candidate)),
			),
		),
	];
}
