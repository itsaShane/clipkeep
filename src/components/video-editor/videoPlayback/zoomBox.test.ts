import { describe, expect, it } from "vitest";
import { moveZoomBox, resizeZoomBox, type ZoomBoxCorner, zoomBoxRect } from "./zoomBox";

const box = { focus: { cx: 0.5, cy: 0.5 }, scale: 2 };

describe("zoom box", () => {
	it("moves by as much as it was dragged, up to the edges", () => {
		expect(moveZoomBox(box, 0.1, -0.05).focus).toEqual({ cx: 0.6, cy: 0.45 });
		expect(moveZoomBox(box, 5, -5).focus).toEqual({ cx: 0.75, cy: 0.25 });
	});

	it.each<[ZoomBoxCorner, number, number]>([
		["nw", 1, 1],
		["ne", -1, 1],
		["sw", 1, -1],
		["se", -1, -1],
	])("zooms in when the %s corner goes inwards, and keeps the opposite corner", (corner, x, y) => {
		const next = resizeZoomBox(box, corner, 0.1 * x, 0.1 * y);
		expect(next.scale).toBe(2.5);
		const { left, top, size } = zoomBoxRect(next);
		const [fixedX, atX] = corner.endsWith("e") ? [left, 0.25] : [left + size, 0.75];
		const [fixedY, atY] = corner.startsWith("s") ? [top, 0.25] : [top + size, 0.75];
		expect(fixedX).toBeCloseTo(atX);
		expect(fixedY).toBeCloseTo(atY);
	});

	it("stays between 1x and 5x and inside the picture", () => {
		expect(resizeZoomBox(box, "se", -1, -1).scale).toBe(5);

		const grown = resizeZoomBox(box, "se", 1, 1);
		expect(grown.scale).toBe(1.33);
		const { left, top, size } = zoomBoxRect(grown);
		expect(Math.max(left, top) + size).toBeLessThanOrEqual(1.000001);

		const inCorner = { focus: { cx: 0.25, cy: 0.25 }, scale: 2 };
		expect(resizeZoomBox(inCorner, "se", 2, 2)).toEqual({
			focus: { cx: 0.5, cy: 0.5 },
			scale: 1,
		});
	});
});
