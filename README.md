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
It is [tested against real `tsc` output](./src/__tests__/emittedLayouts.e2e.test.ts) on [Linux, macOS, and Windows](./.github/workflows/ci.yaml).

## Better than `rm -rf dist && tsc`

- **Cleanup waits for a successful build.** With `tsc && tsc-after`, cleanup runs only after `tsc` succeeds.
- **Outputs stay available.** Dependent packages, dev servers, and IDEs can keep reading `outDir` while you build.
- **Builds can be incremental.** `tsc` can reuse work from the previous build, because its outputs are still there.
- **File watchers stay calm.** They see only the files that changed, instead of a full delete and recreate.

## Install

```sh
npm install --save-dev tsc-after
```

## Usage

### Preview the cleanup

Build your project, then list what `tsc-after` would remove:

```sh
npx tsc
npx tsc-after --dry
```

Everything in `outDir` and `declarationDir` that `tsc` doesn't emit is listed, including files written there by other tools.
If you need any of those files, write them to another directory or [copy them in](#copy-other-files).

### Add it to your build

When the list looks right, run `tsc-after` after `tsc` in `package.json`:

```diff
- "build": "rm -rf dist && tsc"
+ "build": "tsc && tsc-after"
```

If you build with another tsconfig, pass it to both commands:

```json
"build": "tsc -p tsconfig.build.json && tsc-after -p tsconfig.build.json"
```

### Copy other files

Use `--copy` for files that `tsc` doesn't emit, such as schemas or templates.
This copies `src/schema.json` to `schema.json` in `outDir`:

```json
"build": "tsc && tsc-after --copy src/schema.json:schema.json"
```

### Clean up while you work

Run `tsc-after --watch` next to `tsc --watch`, for example with [`concurrently`](https://github.com/open-cli-tools/concurrently):

```json
"dev": "concurrently -k \"tsc -w\" \"tsc-after -w\""
```

Give both commands the same `-p` and output options.
See [watch mode details](./docs/watch.md) for how it decides when to remove a file.

### Speed up repeated builds

Turn on [`incremental`](https://www.typescriptlang.org/tsconfig/#incremental) in your tsconfig, so `tsc` reuses work from the previous build:

```json
{
	"compilerOptions": {
		"incremental": true
	}
}
```

`tsc-after` preserves the [`.tsbuildinfo`](https://www.typescriptlang.org/tsconfig/#tsBuildInfoFile) file that makes this work.

### Safety

`tsc-after` deletes files, so when something looks wrong, it stops before changing anything.

It expects `outDir` and `declarationDir` to hold only generated files.
It refuses to clean either one when it holds your source files or `.git`, lies outside the current working directory or inside `node_modules` or a dot-prefixed directory, or is reached through a symbolic link.
Inside them, it removes only regular files and directories left empty, and leaves symbolic links alone.

It also refuses to run when:

- `outDir` is not set, or `noEmit` is enabled.
- The tsconfig is missing or outside the current working directory.
  (Unlike `tsc`, which searches for tsconfig in parent directories.)
- `--copy` would read from outside the current working directory, would write outside `outDir`, or go through a symbolic link.

## Options

- `--project`, `-p`: Use the project given the path to its configuration file, or to a directory with a `tsconfig.json`.
- `--dry`, `-d`: Preview removals and copies without changing files.
- `--verbose`: Enable verbose logging of removed, copied, and skipped entries.
- `--copy <source>:<destination>`: Copy a file, or the files in a directory, to a path relative to `outDir`.
  The source is relative to the current working directory.
  Files whose size and modification time match the source are skipped; copies keep the source's modification time.
  Repeat the flag to copy more files or directories.
- `--noClean`: Skip cleanup and only run `--copy`.
- `--watch`, `-w`: Watch for changes alongside `tsc --watch`.
- `--help`, `-h`: Print the help message.
- `--version`: Print the version.

**Limitations:** `outFile` is not supported.
Project `references` are not followed for now, so run `tsc-after` for each project.
Watch mode needs to run next to `tsc --watch`, but doesn't wait for a successful build, and may leave some stale files until a later change or a one-shot run.

## Requirements

- TypeScript: 4.2.4 - 6.x, 7.1.2 - 7.x.
- Node.js: 16.19 or later, however watch mode requires at least Node.js 20.19.
  - See [exact compatibility ranges](./.github/DEVELOPMENT.md#testing), as some older versions might still not be supported.

## Release notes

See [`CHANGELOG.md`](./CHANGELOG.md).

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
