import { randomUUID } from "node:crypto";
import { lstat, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { describe, it } from "vitest";

import { isNodeErrorOf } from "../common/errors.ts";
import { pathExists } from "./fs.ts";
import {
	createProject,
	e2eDir,
	repositoryRoot,
	SOURCE_FILE,
} from "./project.ts";

describe("e2e projects", { tags: ["extended"] }, () => {
	it("copies fixtures into isolated projects under the repository", async ({
		expect,
		task,
	}) => {
		const fixtureSource = join(
			repositoryRoot,
			"src/__tests__/fixtures/simple",
			SOURCE_FILE,
		);
		const prefix = `isolated-${randomUUID()}-`;
		const fixtureContents = await readFile(fixtureSource, "utf8");

		const secondProjectDir = await createProject(task, { prefix });
		const firstProjectDir = await createProject(task, { prefix });
		await writeFile(
			join(firstProjectDir, SOURCE_FILE),
			"modified fixture copy",
		);
		const firstProjectExists = await pathExists(firstProjectDir);
		const secondProjectExists = await pathExists(secondProjectDir);

		expect({
			firstProjectContents: await readFile(
				join(firstProjectDir, SOURCE_FILE),
				"utf8",
			),
			firstProjectExists,
			firstProjectParent: dirname(firstProjectDir),
			firstProjectUsesPrefix: basename(firstProjectDir).startsWith(prefix),
			projectDirsAreUnique: firstProjectDir !== secondProjectDir,
			secondProjectContents: await readFile(
				join(secondProjectDir, SOURCE_FILE),
				"utf8",
			),
			secondProjectExists,
			secondProjectUsesPrefix: basename(secondProjectDir).startsWith(prefix),
		}).toStrictEqual({
			firstProjectContents: "modified fixture copy",
			firstProjectExists: true,
			firstProjectParent: e2eDir,
			firstProjectUsesPrefix: true,
			projectDirsAreUnique: true,
			secondProjectContents: fixtureContents,
			secondProjectExists: true,
			secondProjectUsesPrefix: true,
		});
	});

	it("retains a project after creation", async ({ expect, task }) => {
		const projectDir = await createProject(task);

		await expect(pathExists(projectDir)).resolves.toBe(true);
	});

	it("retains a project when fixture setup fails", async ({ expect, task }) => {
		const prefix = `setup-error-${randomUUID()}-`;
		const missingFixtureDir = join(
			repositoryRoot,
			"src/__tests__/fixtures/missing",
		);
		let setupError: unknown;
		try {
			await createProject(task, {
				fixtureDir: missingFixtureDir,
				prefix,
			});
		} catch (error) {
			setupError = error;
		}

		const retainedProjects = (await readdir(e2eDir)).filter((name) =>
			name.startsWith(prefix),
		);
		const [retainedProject] = retainedProjects;
		const retainedProjectDir =
			retainedProjects.length === 1 && retainedProject !== undefined
				? join(e2eDir, retainedProject)
				: undefined;

		expect({
			retainedProjectIsDirectory:
				retainedProjectDir !== undefined &&
				(await lstat(retainedProjectDir)).isDirectory(),
			retainedProjects,
			setupFailed: isNodeErrorOf(setupError, Error, "ENOENT"),
		}).toStrictEqual({
			retainedProjectIsDirectory: true,
			retainedProjects: [expect.stringMatching(prefix)],
			setupFailed: true,
		});
	});
});
