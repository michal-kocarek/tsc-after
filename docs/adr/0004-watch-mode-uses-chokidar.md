# Watch mode uses Chokidar's automatic backend

Supersedes [ADR-0003](./0003-watch-mode-uses-native-fs-watch.md).

Watch mode uses Chokidar 6.0.1's default backend, with no polling fallback.
Its automatic backend passed the focused probes on Linux, macOS, and Windows with Node.js 20.19.0, 22.3.0, 24.0.0, and 26.15.0.

On macOS, a file created before Chokidar's `ready` event was present in its initial scan but did not produce an event.
Watch startup must therefore reconcile the initial inventory before allowing cleanup, and watch replacement must overlap old and new watches until the replacement is ready.

## Considered options

- **Node.js's native `fs.watch`.** It missed immediate changes in the 256-directory probe on macOS and had failures on other tested platform/version combinations.
- **Polling as a fallback.** Rejected to keep the watcher model simple; if the selected backend is not viable on a supported platform, revisit support rather than adding a second backend.
- **Raise the Node.js floor for all runs.** Rejected because one-shot runs do not need the watch-mode minimum.

## Consequences

- Chokidar is a runtime dependency; keep the dependency surface minimal and add dependencies only when they materially improve correctness or simplify maintenance.
- Watch mode requires Node.js 20.19 or newer; one-shot runs keep their existing TypeScript-dependent minimums.
- Load Chokidar only from the watch-mode path so one-shot execution remains compatible with its existing Node.js minimum.
- Do not configure a polling fallback.
