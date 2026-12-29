# Watch-mode cycles hold back rather than remove early

In watch mode, `tsc-after` runs beside `tsc --watch` ([ADR-0002](./0002-watch-mode-runs-beside-tsc-watch.md)) and can't see when a compilation starts, finishes, or fails.
We assume both run together or not at all, for example under `concurrently -k`; running `tsc-after --watch` without `tsc --watch` is unsupported.
A cycle must never remove an output whose source file still exists; any other removal is acceptable even when it turns out premature, because the next compilation or cycle writes the file again if it is still needed.
When a cycle is unsure, it keeps the file, because `tsc --watch` keeps running and a later cycle catches up.

Cycles start once at startup, on changes in a cleanup root (including a cycle's own copies and removals), on changes under a copy source, and on changes in a directory that contains a current source file, so stale outputs go away even when `tsc` writes nothing.
The startup cycle matters because `tsc --watch` with `incremental` writes nothing at startup when nothing changed (checked with TypeScript 6.0.3 and 7.1.2).
Safety comes from when a plan is made and applied, not from which change started the cycle.
A plan is applied only after changes settle, it is discarded if anything changed while it was being made, and recently written outputs are kept.
A file is removed only once a later cycle, a few seconds after the first one planned its removal, plans it again, so a delete-and-restore during a long compilation that `tsc` never sees doesn't cost the output.
Right before removing an output, a cycle checks the files that could produce it and keeps the output if one changed, including being created or renamed, since its removal was first planned.
When a cycle keeps something, `tsc-after` schedules one capped follow-up cycle, so the catch-up doesn't depend on another save.

## Considered options

- **Start cycles only on changes in a cleanup root.** `tsc` writes nothing when a source file nothing imports is deleted, and it writes nothing at all with `noEmitOnError` when a deletion breaks the build (checked with TypeScript 6.0.3 and 7.1.2).
  Stale outputs of those files and of deleted copy sources could stay indefinitely.
  Cycles started by `tsc` writes also run while `tsc` is writing, so they are no safer.
- **Only copy on copy-source changes.** Copying never removes files, so only a cycle's cleanup removes what a deleted copy-source file was copied to.
- **Keep an output while any file that could produce it exists.** This would keep outputs of existing files outside the program forever, such as newly excluded tests; checking whether the file changed since the removal was first planned keeps those removable.
- **Ignore changes in cleanup roots while a cycle applies its own changes.** This saves one silent cycle after each cycle that changed files, but it could also hide a `tsc` write landing at the same moment, which may be the only notice of it.
- **Hold back until `tsc` writes the `.tsbuildinfo` file after a deletion.** This protects users who run `tsc-after --watch` while `tsc` is stopped, which the assumption above rules out; it would also help only with `incremental`.

## Consequences

- An output removed while its source file existed and never changed as far as `tsc` could tell is lost: `tsc --watch` doesn't write unchanged files again ([TypeScript #30602](https://github.com/microsoft/TypeScript/issues/30602)).
  A source file whose deletion `tsc --watch` compiled is written again when it's restored unchanged, and copy destinations are copied again by the next cycle, so removing those is recoverable.
  With `incremental`, a lost output stays lost across `tsc` restarts until its source changes or the `.tsbuildinfo` file is deleted.
- Stale outputs, including former copy destinations and those found at startup, stay a few seconds longer than strictly needed.
- A missed filesystem event can only delay a cycle, never cause a wrong removal, because every cycle reloads the project from disk; so watch mode needs no complete coverage of the files TypeScript reads, including module-resolution candidates.
- Cleanup can run during a failed build, for example removing the output of a deleted source file that another file still imports while `noEmitOnError` blocks the build; fixing the build repairs `outDir`.
- Watching directories of current source files and copy sources sees every relevant deletion without covering module-resolution candidates, because a deletion can affect only files `tsc-after` already knows.
