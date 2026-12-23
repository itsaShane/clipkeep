import type { Point, Rectangle, Size } from "electron";

/** How far the bar is from each edge of its window, which is larger and see-through. */
export interface Insets {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

/** Electron refuses -0 as a coordinate, which is what rounding -0.3 gives. */
export const wholePixels = (value: number) => Math.round(value) + 0;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

/**
 * The recorder bar's window for a size and the middle of its bottom edge, moved as little as it
 * takes to keep the bar itself inside the screen.
 */
export function placeHud(
	anchor: Point,
	size: Size,
	bar: Insets,
	{ x, y, width, height }: Rectangle,
): Rectangle {
	return {
		x: wholePixels(
			clamp(anchor.x - size.width / 2, x - bar.left, x + width - size.width + bar.right),
		),
		// When the bar doesn't fit, its bottom stays reachable. The rest scrolls.
		y: wholePixels(
			Math.min(
				Math.max(anchor.y - size.height, y - bar.top),
				y + height - size.height + bar.bottom,
			),
		),
		width: size.width,
		height: size.height,
	};
}
