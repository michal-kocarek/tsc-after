# Watch mode runs beside `tsc --watch` instead of running it

`tsc-after --watch` is a separate process that users start next to their own `tsc --watch`, for example `concurrently -k "tsc -w" "tsc-after -w"`; it doesn't start, wrap, or host the compiler, and it doesn't read the compiler's output.
Users keep full control of the compiler command and its arguments, and `tsc-after` never compiles or type-checks.
The price is that `tsc-after` can't tell when a compilation starts, finishes, or fails, so cleanup isn't gated on success; [ADR-0001](./0001-watch-cycles-hold-back-rather-than-remove-early.md) covers how cycles stay safe without that signal.

## Considered options

- **Spawn `tsc --watch` and parse its output.** This would give a completion signal, but `tsc-after` would own the compiler's arguments and depend on human-readable output that isn't an API.
  Users who need success-gated hooks already have tools such as `tsc-watch --onSuccess`.
- **Host a watch program through the TypeScript API.** `tsc-after` would compile and type-check itself, and the TypeScript 7.1 API exposes no watch program.

## Consequences

- Both processes must use the same project and output options; `tsc-after` can't see options given only on `tsc`'s command line.
- Cleanup can run before, during, or after a failed compilation.
