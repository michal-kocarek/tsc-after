# Watch mode

`tsc-after --watch` runs alongside `tsc --watch`; it does not start or monitor the compiler.
Use the same project and output options for both processes, and run them together: running the companion alone is unsupported ([ADR-0002](./adr/0002-watch-mode-runs-beside-tsc-watch.md)).
Cleanup is not gated on compiler success and can run during a failed build.
Watch mode cannot be combined with `--dry` and keeps an empty cleanup root.

## Watching and scheduling

Watch mode uses Chokidar's automatic backend without polling.
Startup reconciles the initial inventory before cleanup, and replacement watches overlap the old watches until ready to avoid missing changes ([ADR-0004](./adr/0004-watch-mode-uses-chokidar.md)).
Watches cover cleanup roots recursively, copy sources, directories containing current source files, the selected project's directory, and extended-config directories for TypeScript before 7.
TypeScript 7 does not expose extended-config paths, so those changes take effect on a cycle started by another watched event ([#48](https://github.com/michal-kocarek/tsc-after/issues/48)).
Missing paths are watched through their nearest existing ancestor; a cycle refuses a recursive watch at or above the home directory or filesystem root.

Cycles start at startup and after changes, using a 250 ms quiet period capped at 5 seconds.
A plan is discarded if a watched change arrives while it is being prepared; after five consecutive discarded plans, cycles are throttled to at most one every 5 seconds.
Repeated cycles that change files are similarly throttled after five cycles.

## Holding back removals

Watch mode favors keeping an uncertain output over removing it early ([ADR-0001](./adr/0001-watch-cycles-hold-back-rather-than-remove-early.md)).
A removal must be planned twice at least 2 seconds apart with the same modification time and size.
Recently modified entries are held back using a 1-second margin, as are files with a possible source that changed since the removal was first planned; the margin accounts for filesystems with whole-second timestamps.

Held-back entries can trigger follow-up cycles without another event, but retrying is best effort, not a guarantee of eventual removal.
After five consecutive follow-ups that change nothing, pending entries wait for another file change; entries whose retry time is more than 60 seconds in the future are not automatically retried.
Recoverable errors and refusals end the current cycle and can be retried by a later event or scheduled follow-up; unexpected errors stop the watch session.
