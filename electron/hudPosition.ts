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

/** Clear of the red outline around the area. */
const GAP = 10;

/**
 * Where the bar goes while an area is recorded, as the middle of its window's bottom edge: below
 * the area if there is room, else above or beside it. When the area takes up nearly the whole
 * screen, it goes inside at the bottom. It is never in the recording itself.
 */
export function besideArea(area: Rectangle, size: Size, bar: Insets, screen: Rectangle): Point {
	const width = size.width - bar.left - bar.right;
	const height = size.height - bar.top - bar.bottom;
	const right = screen.x + screen.width;
	const bottom = screen.y + screen.height;
	const areaRight = area.x + area.width;
	const areaBottom = area.y + area.height;

	// The top left corner of the bar itself.
	let x = clamp(area.x + (area.width - width) / 2, screen.x, right - width);
	let y = areaBottom + GAP;
	if (y + height > bottom) {
		const above = area.y - GAP - height;
		if (above >= screen.y) {
			y = above;
		} else {
			y = clamp(areaBottom - height, screen.y, bottom - height);
			if (areaRight + GAP + width <= right) x = areaRight + GAP;
			else if (area.x - GAP - width >= screen.x) x = area.x - GAP - width;
			else y = clamp(areaBottom - GAP - height, screen.y, bottom - GAP - height);
		}
	}
	return { x: x - bar.left + size.width / 2, y: y + height + bar.bottom };
}
