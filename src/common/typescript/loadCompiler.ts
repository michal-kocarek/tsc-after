import ts from "typescript";

import type { Compiler } from "./compiler.ts";

import { UserError } from "../errors.ts";
import {
	TYPESCRIPT_4_2,
	TYPESCRIPT_7_0,
	TYPESCRIPT_7_1_2,
	typescriptVersion,
} from "./version.ts";

export async function loadCompiler(): Promise<Compiler> {
	if (Number.isNaN(typescriptVersion)) {
		throw new UserError(`Cannot parse TypeScript version '${ts.version}'.`);
	}
	if (typescriptVersion < TYPESCRIPT_4_2) {
		throw new UserError(
			"TypeScript 4.1 and earlier are not supported. Use TypeScript 4.2 or later.",
		);
	}

	if (typescriptVersion < TYPESCRIPT_7_0) {
		const { TypeScriptPre7Compiler } =
			await import("./typescriptPre7Compiler.ts");
		return new TypeScriptPre7Compiler();
	}

	if (typescriptVersion < TYPESCRIPT_7_1_2) {
		throw new UserError(
			"TypeScript 7 uses a new compiler API. The first stable release with the API required by tsc-after is 7.1.2; use TypeScript 7.1.2 or later.",
		);
	}

	const { TypeScript7Compiler } = await import("./typescript7Compiler.ts");
	return TypeScript7Compiler.create();
}
