// @vitest-environment node
import { describe, expect, it } from "vitest";
import { besideArea, placeHud, wholePixels } from "./hudPosition";

const screen = { x: 0, y: 0, width: 1536, height: 816 };
const size = { width: 500, height: 100 };
const bar = { left: 12, top: 24, right: 12, bottom: 20 };
const place = (x: number, y: number, on = screen) => placeHud({ x, y }, size, bar, on);

describe("placeHud", () => {
	it("never gives -0, which Electron refuses with an error", () => {
		expect(Object.is(wholePixels(-0.3), 0)).toBe(true);
		const { x, y } = place(249.7, 99.7);
		expect([Object.is(x, 0), Object.is(y, 0)]).toEqual([true, true]);
	});

	it("leaves the bar where it is wanted", () => {
		expect(place(700, 500)).toEqual({ x: 450, y: 400, ...size });
	});

	it("lets the bar touch every edge of the screen, and go no further", () => {
		expect(place(-5000, -5000)).toMatchObject({ x: -12, y: -24 });
		expect(place(5000, 5000)).toMatchObject({ x: 1536 - 500 + 12, y: 816 - 100 + 20 });
	});

	it("works on a screen to the left of the main one", () => {
		const left = { x: -1920, y: -200, width: 1920, height: 1040 };
		expect(place(-5000, -5000, left)).toMatchObject({ x: -1932, y: -224 });
	});
});

describe("besideArea", () => {
	/** Where the bar itself ends up, without the see-through space around it. */
	const barFor = (area: { x: number; y: number; width: number; height: number }, on = screen) => {
		const window = placeHud(besideArea(area, size, bar, on), size, bar, on);
		return {
			left: window.x + bar.left,
			top: window.y + bar.top,
			right: window.x + size.width - bar.right,
			bottom: window.y + size.height - bar.bottom,
		};
	};

	it("is centred just below the area", () => {
		expect(barFor({ x: 500, y: 200, width: 600, height: 300 })).toEqual({
			left: 562,
			top: 510,
			right: 1038,
			bottom: 566,
		});
	});

	it("stays on the screen next to an area at the edge", () => {
		expect(barFor({ x: 0, y: 200, width: 100, height: 300 })).toMatchObject({ left: 0, top: 510 });
		expect(barFor({ x: 1436, y: 200, width: 100, height: 300 })).toMatchObject({ right: 1536 });
	});

	it("goes above an area that reaches the bottom", () => {
		expect(barFor({ x: 500, y: 400, width: 600, height: 400 }).bottom).toBe(390);
	});

	it("goes to a side when there is no room above or below", () => {
		const tall = { y: 10, width: 700, height: 800 };
		expect(barFor({ ...tall, x: 100 })).toMatchObject({ left: 810, bottom: 810 });
		expect(barFor({ ...tall, x: 830 })).toMatchObject({ right: 820, bottom: 810 });
	});

	it("goes inside at the bottom when the area takes up the screen", () => {
		expect(barFor({ x: 10, y: 5, width: 1500, height: 805 })).toMatchObject({ bottom: 800 });
		expect(barFor({ x: 0, y: 0, width: 1536, height: 864 })).toMatchObject({ bottom: 806 });
	});

	it("works on a screen to the left of the main one", () => {
		const left = { x: -1920, y: -200, width: 1920, height: 1040 };
		expect(barFor({ x: -1500, y: 0, width: 600, height: 300 }, left)).toMatchObject({
			left: -1438,
			top: 310,
		});
	});
});
