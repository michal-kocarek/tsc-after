import type { KnipConfig } from "knip";

export default {
	entry: ["src/**/__tests__/*.test.*"],
	ignoreBinaries: ["actionlint"],
	// Changelog preset and pnpm aqua tools aren't detected by Knip.
	ignoreDependencies: [
		"actionlint",
		"conventional-changelog-conventionalcommits",
		"shellcheck",
	],
	project: ["src/**/*.ts", "!src/**/__tests__/fixtures"],
	treatConfigHintsAsErrors: true,
} satisfies KnipConfig;
