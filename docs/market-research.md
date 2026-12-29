# Market Research: TypeScript Build Output Cleanup Tools

This is a research snapshot, not a current market or adoption report.
It was refreshed on 2026-12-29 for project status; search counts and other dated measurements below retain their original collection dates.

## Executive Summary

When developing in TypeScript with `tsc` or `tsc --watch`, deleting, renaming, or refactoring source files leaves orphaned compilation artifacts (`.js`, `.d.ts`, `.js.map`, `.d.ts.map`) in the build output directory (`outDir` / `dist`).

This causes serious developer friction:

- Phantom / ghost type declarations causing subtle type-checking and autocompletion bugs.
- Test runners (e.g. Jest, Vitest, Mocha) executing orphaned test bundles in `dist/`.
- Runtime import errors when converting modules (e.g., `foo.ts` -> `foo/index.ts`).
- Developers forced to run full nukes (`rimraf dist && tsc`), eliminating the performance advantages of incremental builds and `tsc --watch`.

This document synthesizes ecosystem research, community demand on GitHub, the TypeScript team's stance in cited discussions, and the original product opportunity for a TypeScript post-build companion (`tsc-after` — see [`product.md`](./product.md) for the product brief).

As of 2026-12-29, [v2.0.0](https://github.com/michal-kocarek/tsc-after/releases/tag/v2.0.0) supports one-shot cleanup, `--copy` for files and directory contents, and a watch companion.
Run the watch companion alongside `tsc --watch`; it does not wait for a successful compiler build and may leave some stale files until another change or a one-shot run.
The ecosystem counts below are historical measurements, not current adoption figures.

---

## TypeScript Core Team Stance & GitHub Demand

### Community Demand

The issue of stale emit files in `tsc` has been documented and actively discussed for nearly a decade:

- **[#16057](https://github.com/microsoft/TypeScript/issues/16057) (_"Typescript Watch - Cleaning Target Files on Source Deletion"_):** Opened in May 2017 with **150+ upvotes (`+1`)** and consistent community activity spanning 2017–2025+.
- **[#61056](https://github.com/microsoft/TypeScript/issues/61056):** _"Tsc does not behave correctly when files are moved or deleted"_
- **[#36648](https://github.com/microsoft/TypeScript/issues/36648):** _"`tsc --incremental` doesn't clean files from output folder"_
- **[#43193](https://github.com/microsoft/TypeScript/issues/43193):** _"Allow prepending `--watch` with `--clean` in CLI `--build` mode"_
- **[#30602](https://github.com/microsoft/TypeScript/issues/30602) / [#13722](https://github.com/microsoft/TypeScript/issues/13722):** Incremental builds and deleted generated files.

### TypeScript Team Stance and Upstream Status

The cited TypeScript issue discussions show a cautious stance toward deleting files, including concern about removing outputs that may have been written by other tools.
That history is not a guarantee that native cleanup will never be implemented.

One concrete attempt was [microsoft/typescript-go#2710](https://github.com/microsoft/typescript-go/pull/2710), a February 2026 PR proposing stale-output cleanup in the Go-native compiler's watch mode.
It was closed unmerged on 2026-02-10; maintainer Jake Bailey said the change was outside the repository's [scope of acceptable changes](https://github.com/microsoft/typescript-go/blob/main/CONTRIBUTING.md#scope-of-acceptable-changes).
That explains the closure of this contribution, but does not establish a permanent product decision.

A separate [microsoft/TypeScript#65626](https://github.com/microsoft/TypeScript/pull/65626) link in [issue #61056](https://github.com/microsoft/TypeScript/issues/61056) currently returns 404.
Its content and status could not be verified, and there is no evidence that it is the same PR as `typescript-go#2710`.
Recheck upstream before making claims about whether native watch cleanup is planned.

---

## Existing Tools & Competitive Landscape

Several micro-tools were created over the years, many announced directly within TypeScript issue #16057:

| Tool                                               | Status / Last Update | Stars / Downloads  | Limitations & Gaps                                                                                  |
| :------------------------------------------------- | :------------------- | :----------------- | :-------------------------------------------------------------------------------------------------- |
| **`ts-cleaner`** (`TarVK/ts-cleaner`)              | v1.0.5 (Dec 2019)    | 12 stars, ~7k/mo   | Unmaintained; crashes if `dist` missing; no `tsconfig.json` resolution (`rootDir`/`outDir`).        |
| **`ts-purify`** (`insidewhy/ts-purify`)            | v3.0.5 (Nov 2021)    | ~1.5k/mo           | Abandoned; built to fix `ts-cleaner` bugs, but requires external system dependency (`fb-watchman`). |
| **`ts-clean-built`** (`whitecolor/ts-clean-built`) | v1.3.1 (May 2022)    | 10 stars           | CLI to clean outdated outputs; lacks active maintenance and monorepo awareness.                     |
| **`typemon`** (`crestanzio/typemon`)               | v2.0.0 (Feb 2021)    | 3 stars            | Unmaintained; custom file watcher for rename/delete events to run parallel with `tsc --watch`.      |
| **`tsc-clear`** (`SignorMassimo/tsc-clear`)        | Jul 2025             | 19 dl/mo           | Written in Rust, reads `tsconfig.json`, but **Windows-only** with low recorded downloads.           |
| **`ts-clean`** (`koa-next/ts-clean`)               | Dec 2019             | 3 stars, 16 issues | Abandoned prototype.                                                                                |
| **`tsc-cleaner`**                                  | v0.0.3               | 4 dl/mo            | Generic rimraf-style wrapper; not `tsconfig`-aware, no selective pruning.                           |
| **`@dobesv/clean-dest`**                           | May 2025             | 0 stars            | Generic directory mirror/cleaner; not TypeScript or `tsconfig`-aware.                               |

_(Note: Tools like `knip` or `ts-prune` identify unused **source** code, not orphaned **build** outputs)._

---

## Common Workarounds & Why They Fall Short

1. **`rimraf dist && tsc` / `del-cli dist && tsc`**
   - _Drawback:_ Removes all outputs, including the `.tsbuildinfo` file when stored there, and can force full recompilation.
2. **`tsc --build --clean`**
   - _Drawback:_ Deletes _all_ outputs across project references, not just orphaned files.
     Not hookable into standard `tsc --watch` workflows.
3. **Bundlers (esbuild, Vite, tsup, unbuild)**
   - _Drawback:_ Bundlers solve this for bundled applications, but libraries, Node.js microservices, and monorepos emitting declaration files (`.d.ts`) often need pure `tsc` emits.
4. **Task Runners / Build Orchestrators (e.g. Google `wireit`)**
   - _Drawback:_ Heavyweight build system overhead when all the developer wants is a lightweight companion to `tsc`.
5. **DIY Watch Scripts (`chokidar-cli`, `onchange`)**
   - _Drawback:_ Fragile bash one-liners, high CPU usage, race conditions on rapid file rename/move operations.

### Which wipe command people use (GitHub code search, 2026-10-21)

Number of `package.json` files on GitHub containing each phrase (`gh api search/code`, query `"<phrase>" filename:package.json`):

| Phrase                | `package.json` files | With `typescript` in the same file |
| :-------------------- | -------------------: | ---------------------------------: |
| `rm -rf dist`         |                 274k |                               224k |
| `rimraf dist`         |                 199k |                               150k |
| `rm -rf dist && tsc`  |                  16k |                                  — |
| `rimraf dist && tsc`  |                  12k |                                  — |
| `shx rm -rf dist`     |                   9k |                                  — |
| `del-cli dist`        |                   8k |                                  — |
| `tsc --build --clean` |                   8k |                                  — |
| `rimraf lib`          |                 143k |                                  — |
| `rm -rf lib`          |                  19k |                                  — |
| `rimraf build`        |                  25k |                                  — |
| `rm -rf build`        |                  22k |                                  — |

**Takeaway:** for `dist`, `rm -rf` is somewhat more common than `rimraf` (~1.4×), both overall and in files mentioning `typescript`; for `lib` (the older library convention), `rimraf` dominates (~7×).
Neither is a niche habit, so user-facing docs should name both.
npm downloads can't answer this: `rimraf` (~672M/month) is mostly pulled in transitively, and `rm -rf` has no package.

**Caveats:**

- Counts are GitHub's approximate `total_count`, cover indexed default branches only, and include forks and copies of the same template.
- The legacy code search matches tokens, not exact strings, so `rm -rf dist` also matches `shx rm -rf dist` and similar variants.
- A phrase may appear in a `clean` script rather than in `build`, so this measures how often each command is used for wiping, not only wiping before `tsc`.

---

## Current Product Scope

The original product vision has changed as implementation progressed; use this section, not the historical competitive analysis, to describe current behavior.

### Implemented in the current project

- One-shot cleanup uses the selected TypeScript project's emitted-file information to decide which entries to keep.
- `--dry` previews removals and copies, and safety checks constrain cleanup and copy paths.
- `--copy` supports individual files and directory contents.
- `--watch` runs alongside `tsc --watch` to clean up during development; see [watch mode](./watch.md) for its behavior and limitations.

### Limitations and unsupported features

- `outFile` is unsupported, and project references are not followed automatically.
- `--copy` does not support glob patterns.
- TypeScript 7 watch mode does not monitor extended-config changes on its own ([issue #48](https://github.com/michal-kocarek/tsc-after/issues/48)).
- Watch cleanup is not gated on compiler success, and some stale files may remain until a later change or a one-shot run.
- A programmatic Node.js API is not part of the current CLI.

---

## What the community calls the action

Word counts across all comments in TypeScript issues #16057, #61056, #36648, #43193 and #30602 (~48k characters of discussion):

| Word                                            | Occurrences |
| :---------------------------------------------- | ----------: |
| `delete`                                        |          93 |
| `clean`                                         |          70 |
| `remove`                                        |          29 |
| `--clean` (as a requested flag)                 |          26 |
| `sync`                                          |           8 |
| `rimraf`                                        |           6 |
| `stale`                                         |           2 |
| `prune` / `sweep` / `tidy` / `purge` / `orphan` |           0 |

Issue titles themselves use the same vocabulary: _"Cleaning Target Files on Source Deletion"_ (#16057) and _"doesn't clean files from output folder"_ (#36648). `clean` is unambiguously the community's word, and `--clean` is the flag people ask `tsc` for.
