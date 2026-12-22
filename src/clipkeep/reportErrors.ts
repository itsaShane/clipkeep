/**
 * The problem log is made from what a window prints to its console, and only the text gets there:
 * an error loses its stack trace and an object becomes "[object Object]". Spell both out first.
 */
function asText(value: unknown): unknown {
	if (value instanceof Error) {
		const { name, message, stack } = value;
		const title = `${name}: ${message}`;
		return stack?.includes(message) ? stack : `${title}\n${stack ?? ""}`;
	}
	if (typeof value !== "object" || value === null) return value;
	try {
		return JSON.stringify(value) ?? String(value);
	} catch {
		return String(value);
	}
}

if (!import.meta.env.DEV) {
	for (const method of ["info", "warn", "error"] as const) {
		const print = console[method].bind(console);
		console[method] = (...args: unknown[]) => print(...args.map(asText));
	}
	// preventDefault stops Chromium printing its own shorter version as well.
	window.addEventListener("error", (event) => {
		if (!event.error) return;
		event.preventDefault();
		console.error("Uncaught error:", event.error);
	});
	window.addEventListener("unhandledrejection", (event) => {
		event.preventDefault();
		console.error("Unhandled rejection:", event.reason);
	});
}
