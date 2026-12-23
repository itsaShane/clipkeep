let said = false;

/** Tell the problem log how long this window took to show what it was opened for. */
export function sayOpen(what: string) {
	if (said) return;
	said = true;
	// Counted from when the window began to load. This runs just before the picture changes.
	requestAnimationFrame(() =>
		console.info(`Showing ${what} ${Math.round(performance.now())} ms after opening`),
	);
}
