/** file:// URL for a local path, on Windows (C:\, \\server) and macOS alike. */
export function toFileUrl(filePath: string): string {
	const forward = filePath.replace(/\\/g, "/");
	const encoded = forward
		.split("/")
		.map((segment, index) =>
			index === 0 && /^[a-zA-Z]:$/.test(segment) ? segment : encodeURIComponent(segment),
		)
		.join("/");
	if (encoded.startsWith("//")) return `file:${encoded}`;
	return encoded.startsWith("/") ? `file://${encoded}` : `file:///${encoded}`;
}
