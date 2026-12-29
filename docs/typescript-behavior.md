# TypeScript behavior notes

These observations support `tsc-after`'s output-cleanup conformance tests and are not guarantees across every TypeScript version.
Prefer primary-source links, state the exact versions checked, and distinguish documented behavior from project experiments.
Recheck version-specific observations when the supported compiler versions change, and test behavior that affects output cleanup.

## Imported assets and import attributes

[`allowArbitraryExtensions`](https://www.typescriptlang.org/tsconfig/allowArbitraryExtensions.html) lets TypeScript resolve a matching declaration such as `styles.d.css.ts`; it does not copy the CSS file into `outDir`.

TypeScript 7.1 also supports ambient module declarations that match import attributes, such as `type: "css"` and `type: "bytes"` ([announcement](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1/#support-for-import-attributes-in-ambient-modules)).
Those declarations provide types but do not validate that the imported file exists.

The E2E cases in [`emittedLayouts.e2e.test.ts`](../src/__tests__/emittedLayouts.e2e.test.ts) enable declaration emit and verify that CSS and PNG imports produce JavaScript and declaration files, but no asset files; existing asset paths in `outDir` are treated as stale.

JSON is a special case: `resolveJsonModule` can emit JSON, and its behavior has separate coverage in the emitted-layout tests.

## Content mappers

TypeScript content mappers are separate from import-attribute typing.
They are configured by the root-level `contentMappers` field in `tsconfig.json`, not by `compilerOptions`; mapper entries can select extensions and include patterns ([configuration guide](https://www.typescriptlang.org/docs/handbook/content-mappers/introduction.html#configuration)).

The TypeScript CLI requires `--runExternalCode` to execute configured external mapper processes ([CLI guidance](https://www.typescriptlang.org/docs/handbook/content-mappers/introduction.html#cli-and-editor-support)).
The TypeScript 7 adapter in [`typescript7Compiler.ts`](../src/common/typescript/typescript7Compiler.ts) does not enable external code and does not currently inspect `contentMappers`.
Its parsed-command-line API exposes `raw` as `unknown`, so a refusal would need validated mapper parsing and conformance coverage for inherited configurations before it could be considered safe.

Mapper `outputExtensions` can affect declaration output names and require `rewriteRelativeImportExtensions` ([implementation guide](https://www.typescriptlang.org/docs/handbook/content-mappers/implementation.html)).
Behavior when `tsc --runExternalCode` produces mapped outputs that are then cleaned by `tsc-after` has not been established; do not treat content mappers as supported asset copying.

## Input selection and emit eligibility

Since TypeScript 4.1, enabling `checkJs` defaults `allowJs` to `true`; before 4.1, checked JavaScript projects needed both options ([4.1 release notes](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-1.html#checkjs-implies-allowjs)).
When `allowJs` is explicitly `false` with `checkJs: true`, TypeScript 4.2.4, 6.0.3, and 7.1.2 report TS5052 and do not emit included JavaScript inputs ([E2E test](../src/__tests__/emittedLayouts.e2e.test.ts)).
`allowJs` was introduced in 1.8 and `checkJs` in 2.3 ([option reference](https://www.typescriptlang.org/tsconfig/allowJs.html), [checkJs reference](https://www.typescriptlang.org/tsconfig/checkJs.html)), so their existence predates that default change.
`checkJs` also reports diagnostics in JavaScript; with `noEmitOnError: true`, those errors can suppress output ([checkJs](https://www.typescriptlang.org/tsconfig/checkJs.html), [noEmitOnError](https://www.typescriptlang.org/tsconfig/noEmitOnError.html)).

`exclude` filters files found through `include`; it does not prevent imported files from entering the program ([TSConfig reference](https://www.typescriptlang.org/tsconfig/#exclude)).
`noResolve` is the option that prevents imports and references from adding files to the program ([option reference](https://www.typescriptlang.org/tsconfig/noResolve.html)).

In both TypeScript 6.0.3 and 7.1.2, `jsconfig.json` parsing defaults `allowJs` and `noEmit` to `true`; explicit options override these defaults ([6.0.3 parser](https://github.com/microsoft/TypeScript/blob/v6.0.3/src/compiler/commandLineParser.ts), [7.1.2 defaults](https://github.com/microsoft/TypeScript/blob/v7.1.2/tsc/internal/tsoptions/options_generated.go#L301-L315), [7.1.2 parser](https://github.com/microsoft/TypeScript/blob/v7.1.2/tsc/internal/tsoptions/tsconfigparsing.go#L110-L137)).
This is a `jsconfig.json` default, not the general `tsconfig.json` default; for example, setting `noEmit: false` permits eligible JavaScript inputs to emit.
TypeScript 6.0.3 also defaults `maxNodeModuleJsDepth` to `2` for `jsconfig.json`; the option controls dependency JavaScript loading, not whether loaded files emit ([option reference](https://www.typescriptlang.org/tsconfig/maxNodeModuleJsDepth.html), [6.0.3 parser](https://github.com/microsoft/TypeScript/blob/v6.0.3/src/compiler/commandLineParser.ts)).

Being in the program does not guarantee emission: TypeScript 6.0.3's eligibility check excludes declaration files and external-library sources, and normally excludes project-reference source redirects ([compiler utility](https://github.com/microsoft/TypeScript/blob/v6.0.3/src/compiler/utilities.ts)).
JSON has separate emit constraints: with `resolveJsonModule`, TypeScript 6.0.3 requires `outDir` when `outFile` is absent and skips a JSON output that would overwrite its input ([compiler utility](https://github.com/microsoft/TypeScript/blob/v6.0.3/src/compiler/utilities.ts)).

`listEmittedFiles` reports files written in that compilation, rather than a complete list of every output a project could produce ([compiler option reference](https://www.typescriptlang.org/docs/handbook/compiler-options.html)).
In particular, TypeScript 5.6 changed build mode to always write `.tsbuildinfo`, even when `incremental` was not enabled, and to continue building projects with intermediate errors ([5.6 release notes](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-6.html#tsbuildinfo-is-always-written)).
Since TypeScript 4.0, `incremental` can also write `.tsbuildinfo` alongside `noEmit` ([4.0 release notes](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-0.html#--incremental-with---noemit)).

The [`sourceMap` and `inlineSourceMap` options are mutually exclusive](https://www.typescriptlang.org/tsconfig/inlineSourceMap.html); with both enabled, TypeScript 6.0.3 and 7.1.2 reported TS5053 and emitted JavaScript with an inline map but no separate `.js.map` in a one-shot experiment.

## `.tsbuildinfo` file observations

Deletion experiments with TypeScript 6.0.3 and 7.1.2 showed `tsc` refreshing `.tsbuildinfo` before `tsc-after` removed stale outputs in one-shot and watch workflows.
The one-shot behavior is covered by the [incremental E2E tests](../src/__tests__/incremental.e2e.test.ts); watch-mode cleanup also preserves `.tsbuildinfo` at startup ([watch E2E test](../src/__tests__/watch.e2e.test.ts)).
In the one-shot workflow, the next compile emitted nothing, and `tsc-after` left the refreshed `.tsbuildinfo` file unchanged.

These are observations, not guarantees for every compiler version or failed build; if a remaining source imports the deleted file, `tsc` fails and `&&` skips cleanup.
Do not edit `.tsbuildinfo`; it is compiler-owned.
