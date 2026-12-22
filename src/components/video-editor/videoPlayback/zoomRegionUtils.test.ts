import { describe, expect, it } from "vitest";
import type { ZoomRegion } from "../types";
import { computeRegionStrength, findDominantRegion } from "./zoomRegionUtils";

const zoom = (id: string, startMs: number, endMs: number): ZoomRegion => ({
	id,
	startMs,
	endMs,
	depth: 3,
	focus: { cx: 0.5, cy: 0.5 },
});

/** How zoomed in the picture is, every 10 ms. */
const scales = (regions: ZoomRegion[], untilMs: number) =>
	Array.from({ length: untilMs / 10 + 1 }, (_, index) => {
		const { strength, blendedScale } = findDominantRegion(regions, index * 10, {
			connectZooms: true,
		});
		return { timeMs: index * 10, zoomed: blendedScale !== null ? 1 : strength };
	});

describe("zoom timing", () => {
	it.each([
		["short", 1600, 2090],
		["long", 1000, 6000],
	])("only moves the picture inside a %s piece", (_name, start, end) => {
		for (const { timeMs, zoomed } of scales([zoom("a", start, end)], 8000)) {
			if (timeMs <= start || timeMs >= end) expect(zoomed).toBeCloseTo(0, 5);
			else expect(zoomed).toBeGreaterThan(0);
		}
		expect(computeRegionStrength({ startMs: start, endMs: end }, (start + end) / 2)).toBeCloseTo(1);
	});

	it("goes back to normal between two separate zooms", () => {
		const all = scales([zoom("a", 1000, 3000), zoom("b", 4000, 6000)], 7000);
		expect(all.find(({ timeMs }) => timeMs === 3500)?.zoomed).toBe(0);
	});

	it("stays zoomed in without a jump across two touching zooms", () => {
		for (const next of [3000, 3200]) {
			const all = scales([zoom("a", 1000, 3000), zoom("b", next, 5000)], 6000);
			for (const { timeMs, zoomed } of all) {
				if (timeMs >= 2600 && timeMs <= 3900) expect(zoomed).toBe(1);
			}
			expect(all[500].zoomed).toBeCloseTo(0, 5);
		}
	});
});
