<h1 align="center">tsc-after</h1>

<p align="center">Your <code>dist</code>, as <code>tsc</code> should've left it.</p>

<p align="center">
	<a href="https://npmjs.com/package/tsc-after"><img alt="npm version" src="https://img.shields.io/npm/v/tsc-after" /></a>
	<a href="https://github.com/michal-kocarek/tsc-after/actions/workflows/ci.yaml?query=branch%3Amain"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/michal-kocarek/tsc-after/ci.yaml?branch=main&label=CI" /></a>
	<a href="https://scorecard.dev/viewer/?uri=github.com/michal-kocarek/tsc-after"><img alt="OpenSSF Scorecard" src="https://api.scorecard.dev/projects/github.com/michal-kocarek/tsc-after/badge" /></a>
	<a href="https://codecov.io/gh/michal-kocarek/tsc-after"><img alt="Coverage" src="https://img.shields.io/codecov/c/github/michal-kocarek/tsc-after" /></a>
	<a href="./LICENSE.md"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue" /></a>
</p>

`tsc` compiles your files, but it never deletes anything.
Rename `src/foo.ts` to `src/foo/index.ts`, and `dist/foo.js` lives on forever.

`tsc-after` reads your tsconfig, asks TypeScript which files `tsc` emits, and removes every other file in `outDir`, plus any directories left empty.
It is tested against real `tsc` output on Linux and Windows.

## Why not `rm -rf dist && tsc`?

- **No cleanup after a failed build in a one-shot command.** With `tsc && tsc-after`, cleanup runs only after `tsc` succeeds.
- **No wiped `outDir`.** Existing outputs aren't deleted before the build, so dependent packages, dev servers, and IDE type checking can continue to find them.
- **Allow incremental builds.** With `incremental` or `composite`, the `.tsbuildinfo` file and unchanged outputs survive, so `tsc` re-emits only what changed.
- **Quiet file watchers.** IDEs, `node --watch`, nodemon, and test runners avoid a full delete-and-recreate cycle.

## Install

```sh
npm install --save-dev tsc-after
```

Release notes are in [`CHANGELOG.md`](./CHANGELOG.md).

## Usage

In `package.json`, replace the clean-then-compile command:

```diff
- rm -rf dist && tsc
+ tsc && tsc-after
```

> **Important:** If another tool or a script also writes into `outDir` or `declarationDir`, `tsc-after` removes those files as stale, because `tsc` doesn't emit them.
> Point such tools at another directory, or bring their files in with `--copy`.

Try it first with `--dry`, which lists what would be removed without changing any files:

```sh
npx tsc-after --dry
```

More examples:

```sh
# Clean up after a build that uses another tsconfig.
tsc -p tsconfig.build.json && tsc-after -p tsconfig.build.json

# Remove stale outputs, then copy src/schema.json to outDir/schema.json.
tsc && tsc-after --copy src/schema.json:schema.json
```

## Watch mode

Run the TypeScript compiler and cleanup companion together, for example with [`concurrently`](https://github.com/open-cli-tools/concurrently):

```sh
concurrently -k "tsc -w -p tsconfig.build.json" "tsc-after -w -p tsconfig.build.json"
```

Use the same project and output options for both processes; `tsc-after` cannot see compiler-only command-line options.

- `--watch` cannot be combined with `--dry`; one-shot `--dry` is unchanged ([#28](https://github.com/michal-kocarek/tsc-after/issues/28)).
- Watch mode delays stale-output removals by a few seconds ([#28](https://github.com/michal-kocarek/tsc-after/issues/28)).
- Watch mode keeps an empty cleanup root ([#28](https://github.com/michal-kocarek/tsc-after/issues/28)).
- Watch mode can clean during a failed build because it cannot observe compiler success ([#28](https://github.com/michal-kocarek/tsc-after/issues/28)).
- TypeScript 7 extended-config changes take effect when another watched event starts a cycle ([#48](https://github.com/michal-kocarek/tsc-after/issues/48)).
- Running `tsc-after --watch` without `tsc --watch` is unsupported ([#28](https://github.com/michal-kocarek/tsc-after/issues/28)).

Now that `outDir` survives between builds, turn on [`incremental`](https://www.typescriptlang.org/tsconfig/#incremental) in your tsconfig, so `tsc` re-emits only what changed.

## Options

- `--project`, `-p`: Use the project given the path to its configuration file, or to a directory with a `tsconfig.json`.
- `--dry`, `-d`: Preview removals and copies without changing files.
- `--verbose`: Enable verbose logging of removed, copied, and skipped entries.
- `--copy <source>:<destination>`: Copy a file, or the files in a directory, to a path relative to `outDir`.
  The source is relative to the current working directory.
  Files whose size and modification time match the source are skipped; copies keep the source's modification time.
  Repeat the flag to copy more files or directories.
- `--noClean`: Skip cleanup and only run `--copy`.
- `--help`, `-h`: Print the help message.
- `--version`: Print the version.

**Note:** In tsconfig, `outFile` is rejected and `references` are not followed.

## Safety

`tsc-after` deletes files, so it is built to be predictable:

- **Checked against `tsc`.** [Tests](./src/__tests__/emittedLayouts.e2e.test.ts) compile real projects and compare what `tsc-after` keeps with `tsc --listEmittedFiles`.
- **Tested where you run it.** [CI](./.github/workflows/ci.yaml) tests representative combinations of Linux, macOS, Windows, and supported Node.js and TypeScript versions.
- **Refuses rather than guesses.** It stops before changing any file when:
  - `outDir` is not set, or `noEmit` is enabled.
  - `outDir` or `declarationDir` is the current working directory or outside it, contains a source file of the project, or is reached through a symbolic link.
  - A `--copy` source must be a regular file or directory inside the current working directory and must not overlap `outDir` or `declarationDir`; directory sources must not contain symbolic links, special entries, or entries on another device.
  - A `--copy` destination leaves `outDir`, or would be written through a symbolic link.
  - The `--project` path is outside the current working directory.
  - `--project` is omitted and the current working directory has no `tsconfig.json`.
    Unlike `tsc`, it doesn't search parent directories.

## Requirements

- Watch mode requires Node.js 20.19.0 or newer ([#28](https://github.com/michal-kocarek/tsc-after/issues/28)).
- TypeScript 4.2.4–6.x: minimum Node.js 16.19.
- TypeScript 7.1.2–7.x: minimum Node.js 20.16.
- Some Node.js releases are unsupported; see the [exact compatibility ranges](./.github/DEVELOPMENT.md#testing).

## Contributing

See [`CONTRIBUTING.md`](./.github/CONTRIBUTING.md) and [`DEVELOPMENT.md`](./.github/DEVELOPMENT.md).
For project-specific AI agent guidance, see [`AGENTS.md`](./AGENTS.md).

## Contributors

<!-- spellchecker: disable -->
<!-- ALL-CONTRIBUTORS-LIST:START - Do not remove or modify this section -->
<!-- prettier-ignore-start -->
<!-- markdownlint-disable -->
<ul>
<li><a href="https://github.com/michal-kocarek">Michal Kočárek</a> <span title="Code">💻</span> <span title="Content">🖋</span> <span title="Documentation">📖</span> <span title="Ideas, Planning, & Feedback">🤔</span> <span title="Infrastructure (Hosting, Build-Tools, etc)">🚇</span> <span title="Maintenance">🚧</span> <span title="Project Management">📆</span> <span title="Tools">🔧</span></li>
</ul>
<!-- markdownlint-restore -->
<!-- prettier-ignore-end -->

<!-- ALL-CONTRIBUTORS-LIST:END -->
<!-- spellchecker: enable -->
