import { describe, it, vi } from "vitest";

import { runTscAfter } from "./cli.ts";

describe(runTscAfter, { concurrent: false }, () => {
	it("rejects a compatibility executable that is not an absolute Node path", async ({
		expect,
	}) => {
		vi.stubEnv("TSC_AFTER_NODE_EXECUTABLE", "node --version");

		await expect(runTscAfter(["--version"])).rejects.toThrow(
			"TSC_AFTER_NODE_EXECUTABLE must be an absolute path to node or node.exe.",
		);
	});
});
