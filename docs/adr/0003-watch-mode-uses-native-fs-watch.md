# Watch mode uses Node.js's native `fs.watch`

Status: Superseded by [ADR-0004](./0004-watch-mode-uses-chokidar.md).

`tsc-after` has no runtime dependencies beyond the TypeScript already in the project, and `README.md` says so.
Watch mode keeps that by using Node.js's native `fs.watch` instead of a watcher library such as chokidar.
In exchange, only `--watch` requires a newer Node.js than one-shot runs, because recursive `fs.watch` on Linux arrived in Node.js 19.1.

## Considered options

- **chokidar.** It smooths over platform differences, and chokidar 4 supports the current Node.js floor, but it adds a runtime dependency and ends the zero-dependency claim.
- **Raise the Node.js floor for every run.** One-shot runs gain nothing from it, so their users would lose support for no benefit.

## Consequences

- The exact Node.js minimum for `--watch` comes from prototyping on Linux, macOS, and Windows; one minimum applies on all platforms.
- If native watching fails on a supported platform, falling back to a dependency supersedes this ADR and removes the zero-dependency claim from `README.md` and `package.json`.
