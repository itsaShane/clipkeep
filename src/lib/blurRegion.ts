import type { AnnotationRegion, BlurKeyframe } from "@/components/video-editor/types";

/** Position and size of a blur box, in percent of the full, uncropped video frame. */
export interface BlurRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/**
 * Blurs start a little early and end a little late. The frame on screen when a blur is placed can
 * have a timestamp just before the playhead, and that one frame must not slip through unblurred.
 */
const SAFETY_MARGIN_MS = 50;
/** A drag this close to an existing point adjusts that point instead of adding another. */
const SAME_POINT_MS = 50;

export function isBlurActive(region: AnnotationRegion, timeMs: number): boolean {
	return (
		region.type === "blur" &&
		timeMs >= region.startMs - SAFETY_MARGIN_MS &&
		timeMs < region.endMs + SAFETY_MARGIN_MS
	);
}

export function blurRectAt(region: AnnotationRegion, timeMs: number): BlurRect {
	const points = region.keyframes;
	if (!points || points.length === 0) return { ...region.position, ...region.size };
	const after = points.findIndex((point) => point.timeMs > timeMs);
	if (after === 0) return rectOf(points[0]);
	if (after === -1) return rectOf(points[points.length - 1]);
	const from = points[after - 1];
	const to = points[after];
	const t = (timeMs - from.timeMs) / (to.timeMs - from.timeMs);
	const mix = (a: number, b: number) => a + (b - a) * t;
	return {
		x: mix(from.x, to.x),
		y: mix(from.y, to.y),
		width: mix(from.width, to.width),
		height: mix(from.height, to.height),
	};
}

function rectOf({ x, y, width, height }: BlurKeyframe): BlurRect {
	return { x, y, width, height };
}

/** Put the box somewhere: everywhere for a still box, or at this moment for one that moves. */
export function withBlurRect(
	region: AnnotationRegion,
	timeMs: number,
	rect: BlurRect,
): AnnotationRegion {
	const still = {
		...region,
		position: { x: rect.x, y: rect.y },
		size: { width: rect.width, height: rect.height },
	};
	if (!region.keyframes) return still;
	const at = Math.round(Math.max(region.startMs, Math.min(region.endMs, timeMs)));
	const near = region.keyframes.find((point) => Math.abs(point.timeMs - at) <= SAME_POINT_MS);
	const keyframes = [
		...region.keyframes.filter((point) => point !== near),
		{ timeMs: near?.timeMs ?? at, ...rect },
	].sort((a, b) => a.timeMs - b.timeMs);
	return { ...region, keyframes };
}

export function setBlurFollows(
	region: AnnotationRegion,
	follows: boolean,
	timeMs: number,
): AnnotationRegion {
	const rect = blurRectAt(region, timeMs);
	const still = withBlurRect({ ...region, keyframes: undefined }, timeMs, rect);
	return follows ? withBlurRect({ ...still, keyframes: [] }, timeMs, rect) : still;
}

export function removeBlurKeyframe(region: AnnotationRegion, timeMs: number): AnnotationRegion {
	const keyframes = region.keyframes?.filter((point) => point.timeMs !== timeMs);
	// The last point is what says where the box is, so it stays.
	return keyframes && keyframes.length > 0 ? { ...region, keyframes } : region;
}

/** New timing for a region. Moving it carries its points along; trimming an end leaves them. */
export function withSpan(
	region: AnnotationRegion,
	startMs: number,
	endMs: number,
): AnnotationRegion {
	const shift = startMs - region.startMs;
	const moved = shift !== 0 && Math.abs(endMs - region.endMs - shift) <= 2;
	return {
		...region,
		startMs,
		endMs,
		...(region.keyframes && moved
			? {
					keyframes: region.keyframes.map((point) => ({
						...point,
						timeMs: point.timeMs + shift,
					})),
				}
			: {}),
	};
}
