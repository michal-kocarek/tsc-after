# Development

After [forking the repo from GitHub](https://help.github.com/articles/fork-a-repo) and [installing pnpm](https://pnpm.io/installation):

```shell
git clone https://github.com/(your-name-here)/tsc-after
cd tsc-after
pnpm install
```

## Design standards

These standards apply to every change and are checked in review.
Runtime compiler work is limited to parsing configuration and building a program for parsing and module resolution; compiling is allowed only in tests.

- **No emit:** Derive output paths without calling `emit`, `emitToString`, `getJavaScriptEmit`, or `getDeclarationEmit`.
  Compiling adds unnecessary cost for a cleanup tool; ESLint rejects these member calls in production code.
- **No type checking:** Do not call `getTypeChecker`, `getSemanticDiagnostics`, or `getPreEmitDiagnostics`.
  Type checking adds unnecessary cost and is not needed to identify stale outputs; ESLint rejects these member calls in production code.
- **Parity with `tsc`:** Match the installed TypeScript version's output paths.
  Incorrect predictions can delete valid outputs; `emittedLayouts.e2e.test.ts` compares cleanup against `tsc --listEmittedFiles` across the supported version matrix.
- **Refuse rather than guess:** Refuse cleanup with a clear error when output paths cannot be derived reliably.
  This protects files from deletion when a configuration is unsupported; safety and comparison tests check refusals and preserved outputs.
- **Hold back rather than remove early in watch mode:** Keep an output for a later cycle whenever a removal could race a source file; see [ADR-0001](../docs/adr/0001-watch-cycles-hold-back-rather-than-remove-early.md).
- **Validate before changing:** Planners (`resolveCleanupRoots`, `planCopy`, `planCleanup`) only read; apply steps (`applyCleanup`, `applyCopy`) run after every planner has succeeded.
  Run root-level checks before per-entry checks.
  A refusal then leaves the file system unchanged and reports the most basic problem first; e2e refusal tests assert an unchanged `readTree`.
- **Uniform error messages:** Write every error message as full sentences that end with a period, never `!`; `printError` adds the `error: ` prefix.
  Start refusals with `Refusing to <verb>`, then name the subject and the reason, e.g. `Refusing to copy 'src/x.json': it is inside outDir 'dist'.`
  Word invalid-argument errors like `tsc` (e.g. `Option '--noClean' cannot be specified without specifying option '--copy'.`), and pass TypeScript diagnostics through unchanged.
  Quote paths and values in single quotes, and build repeated messages with small helpers in the module that throws them.
- **Safe output paths:** Use `displayPath` for paths printed to users; it makes paths relative to the current working directory where possible and escapes control characters and line separators to prevent terminal control sequences and misleading log lines.
  `printError` also escapes control characters in entire error messages.
- **Uniform summaries:** Start the summary message with `tsc-after:`, and take dry-run and real-run verbs ("Would copy" and "Copied") from the shared `verbs` table in `cycle.ts`.
  Watch mode prepends a local-time timestamp to status and cycle-summary lines; errors remain on stderr and verbose per-entry lines are not timestamped.
  Check new output text against existing wording before adding it, since example strings in plans or issues are illustrations rather than specifications.

Cleanup refuses a cleanup root that is not inside the current working directory, is reached through a symbolic link, or contains source files.
It also refuses a root whose path relative to the current working directory has a dot-prefixed or `node_modules` component, or that directly contains `.git`.
Cleanup removes only regular files and the directories it leaves empty; it skips symbolic links and entries on other devices inside a cleanup root.
Directory copy planning refuses the symbolic links, entries on other devices, and unknown entries that cleanup skips.
`README.md` states these rules by their intent, that cleanup roots hold only generated files, and leaves the exact bounds and the rare cases out.

A copy is up to date when its size matches and its modified time differs from the source's by less than 1 ms.
`applyCopy` preserves source access and modified times with `utimesSync` in seconds; old destinations are recopied once after upgrading, while coarse-time file systems can cause repeated copies.

## Code ownership

[`src/cli.ts`](../src/cli.ts) selects a runnable task from `src/tasks/`; task modules do not call each other.
The [`run`](../src/tasks/run.ts) and [`watch`](../src/tasks/watch.ts) tasks use [`src/cycle.ts`](../src/cycle.ts) for shared planning, application, and reporting.
The watch task coordinates watch-specific lifecycle, scheduling, and source-candidate logic in `src/watch/` with the shared cycle.
`src/common/` holds reusable project, cleanup, copy, path, and utility logic used directly by the tasks and the cycle, so this map is not a rigid dependency stack.

## Watch mode

See [watch mode](../docs/watch.md) for behavior and safety limits, and the linked ADRs for design decisions.
The watch E2E suite exercises Chokidar and the real CLI; the filesystem `ctime` hold-back test uses real files and controlled plan times.
Cover `--watch --dry` as an invalid-arguments case (exit code 2).

## Building

Run `pnpm build` to compile source files from `src/` into `dist/` and clean stale outputs with the source CLI:

```shell
pnpm build
```

Use the watch script to run TypeScript and `tsc-after` together with `tsconfig.build.json` while you save changes:

```shell
pnpm watch
```

Cleanup runs independently and on a best-effort basis, so some stale outputs may remain pending.

## Formatting

[Prettier](https://prettier.io) is used to format code.
It should be applied automatically when you save files in VS Code or make a Git commit.

To manually reformat all files, you can run:

```shell
pnpm format
```

To format specific files, run `pnpm format:files <files>`.

## Linting

This package includes several forms of linting to enforce consistent code quality and styling.
Each should be shown in VS Code, and can be run manually on the command-line:

- `pnpm lint` ([ESLint](https://eslint.org) with [typescript-eslint](https://typescript-eslint.io)): Lints source files, including Bash scripts, JavaScript, Markdown, and TypeScript
- `pnpm lint:knip` ([knip](https://github.com/webpro/knip)): Detects unused files, dependencies, and code exports
- `pnpm lint:package` ([publint](https://publint.dev)): Validates the built package
- `pnpm lint:spelling` ([cspell](https://cspell.org)): Spell checks all repository files
- `pnpm lint:actions` ([actionlint](https://github.com/rhysd/actionlint)): Checks GitHub Actions workflow syntax and expressions
- [zizmor](https://docs.zizmor.sh/): Audits GitHub Actions workflows and actions; CI uses strict collection, the auditor persona, online audits, and GitHub annotations

Pre-commit runs cspell automatically on staged files; run `pnpm lint:spelling` when you want to check the full repository.

To run the same zizmor checks locally, [install zizmor](https://docs.zizmor.sh/installation/) and run `zizmor --strict-collection --persona=auditor .` with `GH_TOKEN` set to enable online audits.

Read the individual documentation for each linter to understand how it can be configured and used best.

ESLint can automatically fix some lint rule complaints across the repository:

```shell
pnpm lint --fix
```

Pass file paths to format or lint only those files, for example `pnpm lint --fix <files>`.

Run `pnpm build` before `pnpm lint` and `pnpm lint:package` so they can check the built files.

## Testing

[Vitest](https://vitest.dev) is used for tests.
Vitest resets mock implementations and restores spies before each test, but does not unmock modules.
Keep asynchronous tests that share mocks or spies sequential; concurrent tests can reset or restore each other's mocks.
Await small independent test operations sequentially for readability; use `Promise.all` when concurrency materially helps, such as with large collections or resource teardown that must attempt every close.
Run the unit and end-to-end projects directly with the default Node runtime:

```shell
pnpm run test:unit
pnpm run test:e2e
```

Run both projects in one coverage run to combine unit and end-to-end subprocess coverage:

```shell
pnpm run test --run --coverage
```

### Running one test

Pass the test file and a distinctive `-t` name pattern directly after `--run`, without an extra `--` separator.
Vitest treats `-t` as a regular expression against full test names, so check that the output reports exactly one test.

```shell
pnpm run test:e2e --run src/__tests__/watch.e2e.test.ts -t 'copies on startup and removes a stale output only after the confirmation delay'
pnpm run test:unit --run src/common/__tests__/util.unit.test.ts -t 'parses -p as an alias for --project'
```

The E2E helper runs the TypeScript entrypoint under Vitest's Node runtime so Vitest can map child-process coverage to production source.
When `TSC_AFTER_NODE_EXECUTABLE` selects another Node executable, the helper runs the built CLI instead; build first, and that subprocess does not contribute source coverage.
The watch E2E tests use the selected CLI runtime; functional watch tests skip below Node.js 20.19.0, while the older-runtime refusal test still runs.
See [`watch.e2e.test.ts`](../src/__tests__/watch.e2e.test.ts) and the [CI matrix](./workflows/ci.yaml) for the runtime coverage.

For compatibility testing with another Node executable, set both `TSC_AFTER_NODE_EXECUTABLE` and `TSC_AFTER_EXPECTED_NODE_VERSION` to its path and version.

```shell
TSC_AFTER_NODE_EXECUTABLE=/path/to/node TSC_AFTER_EXPECTED_NODE_VERSION=18.11.0 pnpm run test:e2e --run
```

The package's Node.js and TypeScript peer ranges live in `package.json`; the supported combination also depends on the TypeScript version and whether watch mode is used.
The CLI uses [`util.parseArgs()`'s `default` option](https://nodejs.org/api/util.html#utilparseargsconfig), added in Node.js 16.19.0 and 18.11.0; this is why the Node.js range is `^16.19.0 || >=18.11.0` and excludes Node.js 17 and 18.0 through 18.10.
The TypeScript peer range is `>=4.2.4 <7 || >=7.1.2 <8`.
TypeScript 7.1.2 uses [`process.getBuiltinModule`](https://nodejs.org/api/process.html#processgetbuiltinmoduleid), added in Node.js 20.16.0 and 22.3.0; Node.js 21 and 22.0 through 22.2 do not provide it.
Although TypeScript 7.1.2 declares Node.js `>=16.20.0`, its `tsc` entrypoint and synchronous API fail on Node.js 16.20.2.
The supported range for TypeScript 7 is `^20.19.0 || >=22.3.0` for both one-shot and watch mode; this is a support boundary, not a new runtime refusal.
For TypeScript 4.2.4–6.x, one-shot runs retain the package's Node.js range, while watch mode requires Node.js 20.19.0 or newer.
These are API availability and runtime requirements, not a policy against odd-numbered Node.js lines; reconsider the exclusions if the CLI or compiler requirements change.
Keep TypeScript 6 as the default development compiler while typechecking and lint tooling still require TypeScript's pre-7 API.
TypeScript 4.2 is the oldest supported minor because earlier versions compute output paths differently without `rootDir`; 4.2.4 is the latest patch of that release line.
`README.md` gives users only a summary of these ranges; keep the exact bounds and their reasons here.

Pull requests use five jobs: Linux and Windows with the locked TypeScript and TypeScript 7.1.2, plus TypeScript 4.2.4 on Node.js 16.19.0/Linux.
All jobs run every unit test; the Linux / TypeScript 7.1.2 job also runs `extended` E2E blocks, while the other four filter them out.
The `extended` tag marks E2E blocks reserved for full conformance runs; untagged tests are included by default.
Pushes to `main`, manual runs, and reusable workflow calls run all unit and E2E tests across every compatibility combination in [`ci-matrix.json5`](./ci-matrix.json5).
To run full validation before merging, open **Actions → CI → Run workflow** and select the PR branch or other ref; the job log prints the exact tested commit SHA and ref.
Manual validation on a PR branch tests that selected commit, not the future merge commit; the `main` push must still pass its own `CI Gate` before release.
Vitest always runs on the development runtime from `package.json`; a Node.js matrix entry selects a CLI runtime for compatibility testing.
Only successful full-matrix runs upload LCOV coverage, including branch records; pull requests do not produce or upload coverage.
The `Codecov` job continues to report PR and full-run test analytics and bundle sizes, while coverage charts include full-suite runs only.
The full matrix includes macOS; runner queue delays happen before execution, and a longer job execution timeout cannot guarantee runner availability, so rerun jobs that fail before a runner is assigned.
The `main branch required checks` ruleset requires `CI Gate` and `Conventional title`; `CI Gate` fails unless `Check`, matrix selection, and the entire test matrix succeed.
Add each CI job that should block merging to the gate's `needs`; do not rely on the branch protection ruleset to interpret optional or skipped jobs.
Repository admins and deploy keys can bypass both checks on PRs and direct pushes, so use the bypass only when the checks cannot run.
The non-required `Codecov` job runs after `CI Gate`, including on failure, and needs no change when gated jobs are added.
Its bundle analysis reports the sizes of files in `dist/`.
Release validation selects the latest CI push run on `main` for the exact release commit and requires its `CI Gate` to succeed; missing, pending, cancelled, failed, or different-commit validation does not qualify.
To reproduce a matrix entry locally, run both test suites through the TypeScript version helper:

```shell
TSC_AFTER_EXPECTED_TYPESCRIPT_VERSION=4.2.4 scripts/with-typescript-version 4.2.4 -- bash -c 'pnpm run test:unit --run && pnpm run test:e2e --run'
```

The helper puts the snapshot's `node_modules/.bin` first on `PATH`, but pnpm can select a colliding binary such as `typescript-7` for bare `tsc`.
Commands that need the requested compiler should resolve `typescript` from the snapshot instead of relying on `tsc` from `PATH`.
Each invocation copies the Git-selected working tree into its own fresh `tmp` workspace and runs the command there.
Run only one E2E suite at a time because Vitest already runs compiler-spawning E2E tests concurrently.
Run `pnpm clean` only after all helper invocations have exited.
Testing a version does not by itself change the supported peer dependency range.

### Diagnosing CI failures

Find `RUN_ID` after `/runs/` in the run URL, and `JOB_ID` after `/job/`.
For a recently pushed commit, list its runs, including those still in progress:

```shell
gh run list --commit "$(git rev-parse HEAD)"
```

A run takes several minutes, so triage each failed job as soon as it finishes instead of waiting for the whole run; every command below except `--log-failed` works on an in-progress run.
Start with the run summary, which lists failed jobs and Vitest annotations with each failed test's file, line, and error:

```shell
gh run view "$RUN_ID"
```

The run summary may omit the test name; query the annotations API for the complete annotations of one job:

```shell
gh api "repos/michal-kocarek/tsc-after/check-runs/$JOB_ID/annotations"
```

`gh run view --log-failed` works after the entire run finishes:

```shell
gh run view "$RUN_ID" --log-failed
```

While a run is in progress, retrieve logs for a finished job directly:

```shell
gh api --allow-escape-sequences "repos/michal-kocarek/tsc-after/actions/jobs/$JOB_ID/logs"
```

Each test matrix entry uploads a one-day artifact with Vitest JSON and JUnit reports for every test run, when available.
After every non-cancelled test run, the artifact also contains `environment.json` with the runner image, Node.js and TypeScript versions, CPUs, memory, load averages, disk space, temporary directory paths, and file name case sensitivity.
On Windows, Node.js reports load averages as zero because Windows does not provide them.
Full validation entries upload LCOV coverage only after their tests pass, and `check` uploads the built `dist/`; the `Codecov` job collects full-run coverage plus test analytics and bundle artifacts.
Download the artifacts uploaded so far with:

```shell
gh run download "$RUN_ID"
```

CI sets `TEST_RESULTS_DIR` to turn on these reports; `vitest.config.ts` writes them there.

`pnpm run test` is an alias for the source tests.
Add the `--coverage` flag to compute source test coverage and place reports in the `coverage/` directory:

```shell
pnpm run test:unit --coverage
```

Note that [console-fail-test](https://github.com/JoshuaKGoldberg/console-fail-test) is enabled for all test runs.
Calls to `console.log`, `console.warn`, and other console methods will cause a test to fail.

Pass argument arrays directly to argument-parsing functions in tests instead of stubbing `process.argv` or making production parameters optional for test convenience.
When a test needs isolated process state, use `vi.stubGlobal("process", { ...process, ... })`; Vitest is configured to restore stubbed globals between tests, so keep the stub and code under test synchronous because tests in a file can run concurrently.

### End-to-end tests

Place E2E tests in `src/__tests__/`.
For E2E test authoring conventions, see [`src/__tests__/AGENTS.md`](../src/__tests__/AGENTS.md).

The E2E project uses one worker and allows two concurrent tests in CI or three locally, as configured in `vitest.config.ts`.
E2E tests run `tsc` and `tsc-after` subprocesses, so excessive parallelism can starve CPU on resource-constrained GitHub Actions runners and cause timeouts.
Keeping one worker prevents concurrent test limits from multiplying across files.
The E2E project has a later `sequence.groupOrder` than unit tests, keeping projects with different worker limits in separate groups.
Keep isolation enabled: compiler tests mock TypeScript in separate files, and disabling isolation can leave module mocks shared across files.
For different local limits, adjust the E2E project's `maxConcurrency` in `vitest.config.ts`; higher values may cause timeouts.
Vitest's `--maxConcurrency` flag does not override this project-level setting.

Reuse `src/__tests__/fixtures/simple` and adjust it in the test with helpers such as `writeJson`.
Add a separate `fixtures/<name>/` directory and pass `fixtureDir` to `withProject` only when setup needs more than a few `writeJson` calls.
Set `"types": []` in fixture tsconfigs and spread `ISOLATED_COMPILER_OPTIONS` from `src/__tests__/project.ts` into `compilerOptions` written by tests.
E2E projects live inside the repository, so without this isolation `tsc` automatically includes the repository's `@types` packages, which older supported TypeScript versions cannot parse.
Compare `readTree(projectDir)` before and after to check that files and symbolic links are unchanged, and use `cliOutcome` to check failure results.

In deletion experiments with TypeScript 6.0.3 and 7.1.2, `tsc` refreshed the `.tsbuildinfo` file before `tsc-after` removed the stale output in one-shot and watch workflows.
In the one-shot workflow, the next compile emitted nothing, and `tsc-after` left the refreshed `.tsbuildinfo` file unchanged.
These are observations, not guarantees for every compiler version or failed build; if a remaining source imports the deleted file, `tsc` fails and `&&` skips cleanup.
Do not edit the `.tsbuildinfo` file; it is compiler-owned.

## Type Checking

You should be able to see suggestions from [TypeScript](https://typescriptlang.org) in your editor for all open files.

However, it can be useful to run the TypeScript command-line (`tsc`) to type check all files in `src/`:

```shell
pnpm tsc
```

Add `--watch` to keep the type checker running in a watch mode that updates the display as you save files:

```shell
pnpm tsc --watch
```

## Merging pull requests

Squash is the only enabled merge method.
Follow the title and blank-body guidance in [CONTRIBUTING.md](./CONTRIBUTING.md), check that `Conventional title` passed, and preserve the title in the merge dialog.
Include any `Co-authored-by:` lines needed to credit other authors.
Auto-merge and branch-update suggestions are enabled.
The `main branch required checks` ruleset requires pull requests with zero approvals, dismisses stale reviews when new commits are pushed, requires conversation resolution, and requires passing, up-to-date `CI Gate` and `Conventional title` checks; the release deploy key can bypass these requirements.
The `main branch is immutable` ruleset prevents deletion, force pushes, and merge commits.
The signature ruleset requires signed commits for `main`; only the release deploy key can bypass it, and repository admins cannot bypass signatures for PR merges.
The `v*` tag rulesets let deploy keys create tags and prevent everyone, including deploy keys, from updating or deleting them.

## Releasing

Run **Actions → Release → Run workflow** on `main`.
The release job requires a successful `CI Gate` from a `push` run on `main` for the exact selected commit before publishing.
Leave **Release version** blank to let [release-it](https://github.com/release-it/release-it) use the version from `package.json` as its current version and recommend an increment from [Conventional Commits](https://www.conventionalcommits.org) since the latest Git tag (`fix:` → patch, `feat:` → minor, breaking change → major).
The conventional-changelog plugin uses Git commits and tags for this recommendation; GitHub Releases are not its input.
The workflow keeps `package.json` at its current version until release-it updates it during a release.
To choose a version yourself, enter three numeric components such as `0.3.0` in **Release version**; prerelease and build metadata suffixes are not supported.
The workflow validates it and passes it to release-it as an explicit override.
The job name includes the supplied version.
An override controls the version number, not the changelog contents: review the commits and breaking changes regardless, and ensure the requested version is appropriate relative to the published package and Git tags.
Select **Dry run** to preview the version release-it selects and the actions it would perform without publishing; the job name marks the preview.
Dry runs still require the `main` branch, the `npm-release` environment, and a successful `CI Gate`, but skip deploy-key setup and Git push checks; they do not verify push authorization or branch-protection behavior.
To publish after reviewing the preview, run the workflow again with **Dry run** unchecked.
For a local, non-publishing preview, run `pnpm release 0.3.0 --ci --dry-run` with the version you intend to use; omit `0.3.0` to preview automatic selection.
The workflow updates `package.json` and `CHANGELOG.md`, commits and tags `vX.Y.Z`, creates a GitHub Release, and stages the package on npm.
See the preset's [default commit types](https://conventional-changelog.js.org/presets/conventional-commits/#default-commit-types) for which prefixes appear in the changelog.
Approve the staged version on npm with 2FA to make it installable.

The conventional-changelog plugin generates or updates `CHANGELOG.md` from commits and Git tags; it does not reconstruct the file from GitHub Releases.
If `CHANGELOG.md` is missing, it can be generated from that Git history, so deleting it is not a safe way to correct a bad entry: an incorrect local tag can produce incorrect version boundaries or entries again.
Keep valid published history, correct only the erroneous changelog entry, and before releasing verify that `package.json` and local tags agree with the versions actually published on npm and tagged in GitHub.
Do not run the workflow while the local package version or tags contain an unreconciled release version.

Git hooks run [commitlint](https://commitlint.js.org) on every new commit message and on all commits pushed to `main`.

The PR-title check in `.github/workflows/pr-title.yaml` uses `pull_request_target` so it can validate title edits, but checks out only the trusted default branch and never PR code.
Keep its GitHub Actions event policy scoped to that workflow, and do not fetch or execute pull-request content in it.
The check validates the PR title, not the final squash message, which GitHub lets the merger edit; preserve the checked title when merging.

npm authenticates the workflow through [trusted publishing](https://docs.npmjs.com/trusted-publishers/) (no token) and adds provenance automatically.
The trusted publisher on npm must point to workflow `release.yaml` and environment `npm-release`.
