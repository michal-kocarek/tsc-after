import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { describe, it, vi } from "vitest";

vi.mock<typeof ts & { default: typeof ts }>(
	import("typescript"),
	async (importOriginal) => {
		const typescript = await importOriginal();

		return { ...typescript, default: { ...typescript.default } };
	},
);

import { UserError } from "../../errors.ts";
import { TypeScriptPre7Compiler } from "../typescriptPre7Compiler.ts";
import { TYPESCRIPT_6_0, typescriptVersion } from "../version.ts";

const COMMON_SOURCE_DIRECTORY_ERROR =
	"Cannot determine the effective rootDir because TypeScript's Program.getCommonSourceDirectory method is unavailable or returned a non-string value.";

describe.skipIf(typescriptVersion >= TYPESCRIPT_6_0)(
	TypeScriptPre7Compiler,
	{ concurrent: false },
	() => {
		it.for([
			{ name: "missing", value: undefined },
			{ name: "not callable", value: 1 },
			{ name: "returning a non-string", value: () => undefined },
		])(
			"refuses cleanup when getCommonSourceDirectory is $name",
			({ name, value }, { expect, onTestFinished }) => {
				const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "tsc-after-"));
				onTestFinished(() => {
					fs.rmSync(projectDir, { force: true, recursive: true });
				});
				fs.writeFileSync(path.join(projectDir, "index.ts"), "export {};");
				const configFilePath = path.join(projectDir, "tsconfig.json");
				fs.writeFileSync(
					configFilePath,
					JSON.stringify({ files: ["index.ts"] }),
				);

				const createProgram = ts.createProgram;
				vi.spyOn(ts, "createProgram").mockImplementation((...args) => {
					const program = createProgram(...args);
					if (name === "missing") {
						return new Proxy(program, {
							has: (target, property) =>
								property !== "getCommonSourceDirectory" && property in target,
						});
					}
					Object.defineProperty(program, "getCommonSourceDirectory", { value });
					return program;
				});

				expect(() =>
					new TypeScriptPre7Compiler().parseProject(configFilePath),
				).toThrow(new UserError(COMMON_SOURCE_DIRECTORY_ERROR));
			},
		);
	},
);
