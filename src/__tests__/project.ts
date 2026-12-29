import type { TestContext } from "vitest";

import { cp, mkdir, mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
export const e2eDir = resolve(repositoryRoot, ".tmp/e2e");
export const SOURCE_FILE = "src/lib.ts";

// E2e projects live inside the repo, so tsc otherwise auto-includes its @types,
// which older supported TypeScript versions cannot parse.
export const ISOLATED_COMPILER_OPTIONS = { types: [] } as const;

const simpleFixtureDir = resolve(
	repositoryRoot,
	"src/__tests__/fixtures/simple",
);

interface ProjectOptions {
	fixtureDir?: string;
	prefix?: string;
}

export async function createProject(
	task: TestContext["task"],
	options: ProjectOptions = {},
): Promise<string> {
	const fullName = task.fullTestName.toLowerCase();

	const folderPrefix = [
		Math.round(Date.now() / 1000).toString(16),
		(fullName.length > 80
			? `${fullName.substring(0, 30)}_${fullName.substring(fullName.length - 49)}`
			: fullName
		)
			.replaceAll(/[^0-9_a-z]/gv, " ")
			.trim()
			.replaceAll(/\s+/gv, "-"),

		"",
	].join("-");

	await mkdir(e2eDir, { recursive: true });

	const projectDir = await mkdtemp(
		join(e2eDir, options.prefix ?? folderPrefix),
	);

	await cp(options.fixtureDir ?? simpleFixtureDir, projectDir, {
		recursive: true,
	});

	return projectDir;
}
