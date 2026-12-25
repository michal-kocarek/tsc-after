import { describe, it } from "vitest";

import { loadChokidar } from "../watch.ts";

describe(loadChokidar, () => {
	it("loads Chokidar on demand", async ({ expect }) => {
		const chokidar = await loadChokidar();

		expect(chokidar.watch).toBeTypeOf("function");
	});
});
