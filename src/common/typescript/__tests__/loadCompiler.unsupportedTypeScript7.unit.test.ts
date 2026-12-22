import { describe, it, vi } from "vitest";

const mockedTypeScript = vi.hoisted(() => ({ version: "7.0.0" }));

vi.mock(import("typescript"), async (importOriginal) => {
	const ts = await importOriginal();

	return {
		...ts,
		default: {
			...ts.default,
			get version() {
				return mockedTypeScript.version;
			},
		},
	};
});

describe("unsupported TypeScript 7 versions before 7.1.2", () => {
	it("rejects unsupported stable and prerelease versions", async ({
		expect,
	}) => {
		for (const version of ["7.0.0", "7.1.0-beta", "7.1.1-rc", "7.1.1"]) {
			mockedTypeScript.version = version;
			vi.resetModules();

			const [{ loadCompiler }, { UserError }] = await Promise.all([
				import("../loadCompiler.ts"),
				import("../../errors.ts"),
			]);
			const result = loadCompiler();

			await expect(result).rejects.toBeInstanceOf(UserError);
			await expect(result).rejects.toThrow(
				"TypeScript 7 uses a new compiler API. The first stable release with the API required by tsc-after is 7.1.2; use TypeScript 7.1.2 or later.",
			);
		}
	});
});
