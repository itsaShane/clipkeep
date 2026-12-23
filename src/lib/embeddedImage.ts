const START = /^data:image\/(?:png|jpe?g|webp|gif|bmp|avif);base64,/;

/** A picture that is all there in the address itself, so that showing it fetches nothing. */
export function isEmbeddedImage(value: unknown): boolean {
	if (typeof value !== "string") return false;
	const start = START.exec(value)?.[0].length;
	// Looks for what doesn't belong, because matching all of a large picture needs too much memory.
	return start !== undefined && value.length > start && !/[^A-Za-z0-9+/=]/.test(value.slice(start));
}
