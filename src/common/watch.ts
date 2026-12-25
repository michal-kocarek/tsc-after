/** Loads Chokidar only when watch mode needs it. */
export function loadChokidar() {
	return import("chokidar");
}
