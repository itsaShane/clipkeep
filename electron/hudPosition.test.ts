// @vitest-environment node
import { describe, expect, it } from "vitest";
import { placeHud, wholePixels } from "./hudPosition";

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
