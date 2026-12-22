import { MAX_ZOOM_SCALE, MIN_ZOOM_SCALE, type ZoomFocus } from "../types";
import { clampFocusToScale } from "./focusUtils";

/** The part of the picture that a zoom fills the frame with. Smaller means more zoom. */
export interface ZoomBox {
	focus: ZoomFocus;
	scale: number;
}

export type ZoomBoxCorner = "nw" | "ne" | "sw" | "se";

/** Where the box is, as fractions of the picture. It is always the picture's own shape. */
export function zoomBoxRect({ focus, scale }: ZoomBox) {
	const { cx, cy } = clampFocusToScale(focus, scale);
	const size = 1 / scale;
	return { left: cx - size / 2, top: cy - size / 2, size };
}

/** Move the box by a fraction of the picture, up to the edges. */
export function moveZoomBox({ focus, scale }: ZoomBox, dx: number, dy: number): ZoomBox {
	const from = clampFocusToScale(focus, scale);
	return { scale, focus: clampFocusToScale({ cx: from.cx + dx, cy: from.cy + dy }, scale) };
}

/** Drag one corner. The opposite corner stays where it is. */
export function resizeZoomBox(
	box: ZoomBox,
	corner: ZoomBoxCorner,
	dx: number,
	dy: number,
): ZoomBox {
	const { left, top, size } = zoomBoxRect(box);
	const signX = corner.endsWith("e") ? 1 : -1;
	const signY = corner.startsWith("s") ? 1 : -1;
	const fixedX = signX > 0 ? left : left + size;
	const fixedY = signY > 0 ? top : top + size;
	const room = Math.min(signX > 0 ? 1 - fixedX : fixedX, signY > 0 ? 1 - fixedY : fixedY);
	const wanted = Math.min(room, size + (signX * dx + signY * dy) / 2);
	// Two decimals, like the zoom slider.
	const rounded = Math.round(100 / Math.max(wanted, 1 / MAX_ZOOM_SCALE)) / 100;
	const scale = Math.max(MIN_ZOOM_SCALE, Math.min(MAX_ZOOM_SCALE, rounded));
	const half = 1 / scale / 2;
	return {
		scale,
		focus: clampFocusToScale({ cx: fixedX + signX * half, cy: fixedY + signY * half }, scale),
	};
}
