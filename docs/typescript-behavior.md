# TypeScript behavior notes

These observations support `tsc-after`'s output-cleanup conformance tests and are not guarantees across every TypeScript version.
Recheck them when the supported compiler versions change and lock either existing or further observations with version ranges when we will expand supported version range.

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

Behavior when `tsc --runExternalCode` produces mapped outputs that are then cleaned by `tsc-after` has not been established; do not treat content mappers as supported asset copying.

## `.tsbuildinfo` file observations

Deletion experiments with TypeScript 6.0.3 and 7.1.2 showed `tsc` refreshing `.tsbuildinfo` before `tsc-after` removed stale outputs in one-shot and watch workflows.
In the one-shot workflow, the next compile emitted nothing, and `tsc-after` left the refreshed `.tsbuildinfo` file unchanged.

These are observations, not guarantees for every compiler version or failed build; if a remaining source imports the deleted file, `tsc` fails and `&&` skips cleanup.
Do not edit `.tsbuildinfo`; it is compiler-owned.
