const pad = (value: number) => String(value).padStart(2, "0");

/** "Recording 2026-12-22 at 10.33.06" - sorts by date and is legal on Windows and macOS. */
export function captureBaseName(kind: "Recording" | "Screenshot", at: Date): string {
	const date = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
	const time = `${pad(at.getHours())}.${pad(at.getMinutes())}.${pad(at.getSeconds())}`;
	return `${kind} ${date} at ${time}`;
}

/** Whether a name is one that ClipKeep gives by itself, also to a copy. */
export const isCaptureName = (name: string) =>
	/^(Recording|Screenshot) \d{4}-\d\d-\d\d at \d\d\.\d\d\.\d\d( edited| \(\d+\))*$/.test(name);

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** Returns a safe file name (no extension) or null when nothing usable is left. */
export function sanitizeFileName(input: string): string | null {
	const cleaned = Array.from(input)
		.filter((ch) => ch.charCodeAt(0) >= 32 && !'<>:"/\\|?*'.includes(ch))
		.join("")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 120)
		.replace(/[. ]+$/, "");
	if (!cleaned || cleaned.startsWith(".") || RESERVED.test(cleaned)) return null;
	return cleaned;
}
