import path from "node:path";
import { describe, it } from "vitest";

import { getSourceCandidatePaths } from "../sourceCandidates.ts";

const configDirPath = path.resolve("/proj");
const cleanupRootPath = path.join(configDirPath, "dist");
const srcDirPath = path.join(configDirPath, "src");
const typesDirPath = path.join(configDirPath, "types");
const options = {
	configDirPath,
	outputDirPaths: [cleanupRootPath],
	rootDir: configDirPath,
	useCaseSensitiveFileNames: true,
};
const srcOptions = { ...options, rootDir: srcDirPath };

function under(base: string, ...names: string[]) {
	return names.map((name) => path.join(base, name));
}

describe(getSourceCandidatePaths, () => {
	it.for([
		"a.js",
		"a.js.map",
		"a.mjs",
		"a.cjs",
		"a.jsx",
		"a.json",
		"a.json.map",
	])("strips the output extension of %s", (name, { expect }) => {
		expect(
			getSourceCandidatePaths(path.join(cleanupRootPath, name), options),
		).toStrictEqual(
			under(
				configDirPath,
				"a.ts",
				"a.tsx",
				"a.mts",
				"a.cts",
				"a.js",
				"a.jsx",
				"a.mjs",
				"a.cjs",
				"a.json",
				"a",
			),
		);
	});

	it.for(["a.d.ts", "a.d.ts.map", "a.d.mts", "a.d.cts", "a.d.cts.map"])(
		"strips the declaration extension of %s from a declarationDir",
		(name, { expect }) => {
			const result = getSourceCandidatePaths(
				path.join(cleanupRootPath, name),
				options,
			);

			expect(result).toContain(path.join(configDirPath, "a.ts"));
			expect(result).toContain(path.join(configDirPath, "a"));
			expect(result).not.toContain(path.join(configDirPath, "a.d"));
		},
	);

	it("lists candidates under rootDir and the config dir", ({ expect }) => {
		const result = getSourceCandidatePaths(
			path.join(cleanupRootPath, "a.js"),
			srcOptions,
		);

		expect(result).toHaveLength(20);
		expect(result.slice(0, 2)).toStrictEqual(
			under(srcDirPath, "a.ts", "a.tsx"),
		);
		expect(result).toContain(path.join(configDirPath, "a.ts"));
	});

	it("has no duplicates when rootDir equals the config dir", ({ expect }) => {
		const result = getSourceCandidatePaths(
			path.join(cleanupRootPath, "a.js"),
			options,
		);

		expect(new Set(result).size).toBe(result.length);
		expect(result).toHaveLength(10);
	});

	it("includes a .js source for allowJs", ({ expect }) => {
		expect(
			getSourceCandidatePaths(path.join(cleanupRootPath, "a.js"), srcOptions),
		).toContain(path.join(srcDirPath, "a.js"));
	});

	it("maps nested subdirectories", ({ expect }) => {
		const result = getSourceCandidatePaths(
			path.join(cleanupRootPath, "x", "y", "a.d.ts.map"),
			srcOptions,
		);

		expect(result).toContain(path.join(srcDirPath, "x", "y", "a.ts"));
		expect(result).toContain(path.join(configDirPath, "x", "y", "a.mts"));
	});

	it("includes the bare stem for arbitrary extension declarations", ({
		expect,
	}) => {
		expect(
			getSourceCandidatePaths(
				path.join(cleanupRootPath, "x.d.css.ts"),
				options,
			),
		).toContain(path.join(configDirPath, "x.css"));
	});

	it("returns the mapped path for an unknown extension", ({ expect }) => {
		expect(
			getSourceCandidatePaths(
				path.join(cleanupRootPath, "sub", "a.tsbuildinfo"),
				srcOptions,
			),
		).toStrictEqual([
			path.join(srcDirPath, "sub", "a.tsbuildinfo"),
			path.join(configDirPath, "sub", "a.tsbuildinfo"),
		]);
	});

	it.for(["foo.d.ts", "foo.d.ts.map"])(
		"maps %s in a declarationDir nested in outDir relative to the declarationDir",
		(name, { expect }) => {
			const result = getSourceCandidatePaths(
				path.join(cleanupRootPath, "types", name),
				{
					...srcOptions,
					outputDirPaths: [
						cleanupRootPath,
						path.join(cleanupRootPath, "types"),
					],
				},
			);

			expect(result).toContain(path.join(srcDirPath, "foo.ts"));
			expect(result).toContain(path.join(srcDirPath, "types", "foo.ts"));
		},
	);

	it("maps a declarationDir outside outDir relative to the declarationDir", ({
		expect,
	}) => {
		const declarationPath = path.join(typesDirPath, "foo.d.ts");
		const result = getSourceCandidatePaths(declarationPath, {
			...srcOptions,
			outputDirPaths: [cleanupRootPath, typesDirPath],
		});

		expect(result).toStrictEqual(
			getSourceCandidatePaths(declarationPath, {
				...srcOptions,
				outputDirPaths: [typesDirPath],
			}),
		);
		expect(result).toContain(path.join(srcDirPath, "foo.ts"));
	});
});
