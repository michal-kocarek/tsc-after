import type { KnipConfig } from "knip";

export default {
	entry: ["src/**/__tests__/*.test.*"],
	ignoreBinaries: ["actionlint"],
	// Changelog preset, pnpm aqua tools, and npm invoked by release-it aren't detected by Knip.
	ignoreDependencies: [
		"actionlint",
		"conventional-changelog-conventionalcommits",
		"npm",
		"shellcheck",
	],
	project: ["src/**/*.ts", "!src/**/__tests__/fixtures"],
	treatConfigHintsAsErrors: true,
} satisfies KnipConfig;
