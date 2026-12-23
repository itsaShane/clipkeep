/** Turning events into lines for the problem log. Kept apart from Electron so it can be tested. */

/** DEBUG is for the steps in between, which only matter when something needs explaining. */
export type LogLevel = "DEBUG" | "INFO" | "WARN" | "ERROR";

const MAX_ENTRY = 6000;

const escapeForRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Make text safe to pass on: the home folder (which holds the person's name) becomes "~", and
 * embedded pictures and other data are dropped, so no part of a capture can end up in the log.
 */
export function cleanLogText(text: string, homeDir: string): string {
	let cleaned = text.replace(/data:[\w.+-]*\/?[\w.+-]*[;,][^\s"'`)]*/g, "data:(left out)");
	const parts = homeDir.split(/[\\/]+/).filter(Boolean);
	if (parts.length > 1) {
		// Paths turn up with \ or /, doubled inside JSON, and percent-encoded inside file URLs.
		const pattern = parts
			.map((part) => {
				const encoded = encodeURIComponent(part);
				const plain = escapeForRegExp(part);
				return encoded === part ? plain : `(?:${plain}|${escapeForRegExp(encoded)})`;
			})
			.join("[\\\\/]+");
		const start = homeDir.startsWith("/") ? "/+" : "";
		cleaned = cleaned.replace(new RegExp(`${start}${pattern}(?![\\w-])`, "gi"), "~");
	}
	return cleaned.length > MAX_ENTRY
		? `${cleaned.slice(0, MAX_ENTRY)}… (${cleaned.length - MAX_ENTRY} more characters)`
		: cleaned;
}

/** Local time with its offset, so an entry can be matched to when the person saw the problem. */
export function logTime(date: Date): string {
	const pad = (value: number, width = 2) => String(Math.abs(value)).padStart(width, "0");
	const offset = -date.getTimezoneOffset();
	return (
		`${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
		`${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)} ` +
		`${offset < 0 ? "-" : "+"}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`
	);
}

export function formatLogEntry(date: Date, level: LogLevel, source: string, text: string): string {
	// Indent what follows the first line, so a stack trace reads as one entry.
	return `${logTime(date)} ${level.padEnd(5)} [${source}] ${text.trimEnd().replace(/\r?\n/g, "\n    ")}\n`;
}

/** One line about the app's memory, with its biggest parts first. */
export function memoryLine(
	when: string,
	parts: Array<{ name: string; mb: number; cpu: number }>,
	growth: number | null,
	freeGb: number,
	totalGb: number,
): string {
	const sum = (values: number[]) => Math.round(values.reduce((total, value) => total + value, 0));
	const each = [...parts]
		.sort((a, b) => b.mb - a.mb)
		.map(({ name, mb }) => `${name} ${Math.round(mb)}`)
		.join(", ");
	const change = Math.round(growth ?? 0);
	const since = growth === null ? "" : `${change < 0 ? "" : "+"}${change} MB since the start, `;
	return (
		`Memory ${when}: ${sum(parts.map(({ mb }) => mb))} MB in ${parts.length} processes (${each}), ` +
		`${since}processor ${sum(parts.map(({ cpu }) => cpu))}%, ` +
		`computer has ${freeGb.toFixed(1)} of ${totalGb.toFixed(0)} GB free`
	);
}

/** The reason an internal request failed, or null when it worked or the person cancelled it. */
export function failureReason(result: unknown): string | null {
	if (!result || typeof result !== "object") return null;
	const { success, ok, canceled, error, message } = result as Record<string, unknown>;
	if ((success !== false && ok !== false) || canceled) return null;
	const reason = error ?? message;
	if (!reason) return null;
	if (typeof reason === "string") return reason;
	const nested = (reason as { message?: unknown }).message;
	return typeof nested === "string" ? nested : JSON.stringify(reason);
}
