import { getAssetPath } from "@/lib/assetPath";
import { isEmbeddedImage } from "@/lib/embeddedImage";

export const WALLPAPER_COUNT = 18;

export const WALLPAPER_PATHS: readonly string[] = Array.from(
	{ length: WALLPAPER_COUNT },
	(_, i) => `/wallpapers/wallpaper${i + 1}.jpg`,
);

export const DEFAULT_WALLPAPER = WALLPAPER_PATHS[0];

export type WallpaperClassification =
	| { kind: "color"; value: string }
	| { kind: "gradient"; value: string }
	| { kind: "image"; path: string };

const GRADIENT_RE = /^(repeating-)?(linear|radial|conic)-gradient\(/;
const COLOR_FUNCTIONS = "rgba?|hsla?|hwb|lab|lch|oklab|oklch|color";
const COLOR_RE = new RegExp(
	`^(#[\\da-f]{3,8}|[a-z]+|(${COLOR_FUNCTIONS})\\([\\w\\s.,%/+-]*\\))$`,
	"i",
);
const GRADIENT_FUNCTION_RE = new RegExp(
	`^((repeating-)?(linear|radial|conic)-gradient|${COLOR_FUNCTIONS}|calc)$`,
	"i",
);
const BUNDLED_IMAGE_RE = /^\/?wallpapers\/[\w-]+\.\w+$/;

export const isPlainColor = (value: unknown): value is string =>
	typeof value === "string" && COLOR_RE.test(value.trim());

/** Colours only: CSS can also name an image in a gradient, and the browser would go and get it. */
function isPlainGradient(value: string): boolean {
	if (!GRADIENT_RE.test(value) || /[^\w\s.,%#()+/*-]/.test(value)) return false;
	return [...value.matchAll(/([\w-]*)\s*\(/g)].every(
		([, name]) => !name || GRADIENT_FUNCTION_RE.test(name),
	);
}

/**
 * A project file can come from anyone, so what it calls its background is used only when it is a
 * colour, a gradient, one of our own pictures or a picture inside the project itself.
 */
export function isSafeWallpaper(value: string): boolean {
	const trimmed = value.trim();
	return (
		isPlainColor(trimmed) ||
		isPlainGradient(trimmed) ||
		BUNDLED_IMAGE_RE.test(trimmed) ||
		isEmbeddedImage(trimmed)
	);
}

export function classifyWallpaper(value: string): WallpaperClassification {
	const trimmed = value.trim();
	if (!isSafeWallpaper(trimmed)) return { kind: "color", value: "#000000" };
	if (GRADIENT_RE.test(trimmed)) return { kind: "gradient", value: trimmed };
	if (isPlainColor(trimmed)) return { kind: "color", value: trimmed };
	return { kind: "image", path: trimmed };
}

const ALLOWED_IMAGE_PREFIX = "/wallpapers/";

export class UnsafeImagePrefixError extends Error {
	constructor(prefix: string) {
		super(`Image wallpaper path must live under ${prefix}`);
		this.name = "UnsafeImagePrefixError";
	}
}

export function resolveImageWallpaperUrl(imagePath: string): string {
	if (isEmbeddedImage(imagePath)) return imagePath;
	const withLeadingSlash = imagePath.startsWith("/") ? imagePath : `/${imagePath}`;
	if (!withLeadingSlash.startsWith(ALLOWED_IMAGE_PREFIX)) {
		throw new BackgroundLoadError(imagePath, new UnsafeImagePrefixError(ALLOWED_IMAGE_PREFIX));
	}
	try {
		return getAssetPath(withLeadingSlash.slice(1));
	} catch (cause) {
		if (cause instanceof BackgroundLoadError) throw cause;
		throw new BackgroundLoadError(imagePath, cause);
	}
}

export class BackgroundLoadError extends Error {
	readonly url: string;
	readonly cause?: unknown;

	constructor(url: string, cause?: unknown) {
		super(`Failed to load background image: ${displayBasename(url)}`);
		this.name = "BackgroundLoadError";
		this.url = url;
		this.cause = cause;
	}

	get displayUrl(): string {
		return displayBasename(this.url);
	}
}

function displayBasename(url: string): string {
	if (url.startsWith("data:")) {
		return "data:…";
	}
	try {
		const parsed = new URL(url);
		const last = parsed.pathname.split("/").filter(Boolean).pop();
		return last ? decodeURIComponent(last) : "(unknown)";
	} catch {
		const last = url.split("/").filter(Boolean).pop();
		return last ?? "(unknown)";
	}
}
