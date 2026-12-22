import { describe, expect, it } from "vitest";
import {
	type AnnotationRegion,
	DEFAULT_ANNOTATION_STYLE,
	DEFAULT_BLUR_DATA,
	MAX_BLUR_BLOCK_SIZE,
} from "@/components/video-editor/types";
import { blurBlockPx, normalizeBlurData } from "./blurEffects";
import {
	blurRectAt,
	isBlurActive,
	removeBlurKeyframe,
	setBlurFollows,
	withBlurRect,
	withSpan,
} from "./blurRegion";

const still: AnnotationRegion = {
	id: "blur",
	startMs: 1000,
	endMs: 5000,
	type: "blur",
	content: "",
	position: { x: 10, y: 20 },
	size: { width: 30, height: 40 },
	style: DEFAULT_ANNOTATION_STYLE,
	zIndex: 1,
	blurData: DEFAULT_BLUR_DATA,
};
const box = (x: number) => ({ x, y: 20, width: 30, height: 40 });

describe("blur settings", () => {
	it("replaces anything unknown in a project file", () => {
		expect(normalizeBlurData(undefined)).toEqual(DEFAULT_BLUR_DATA);
		expect(
			normalizeBlurData({ type: "nope", shape: "freehand", color: 3, blockSize: Number.NaN }),
		).toEqual(DEFAULT_BLUR_DATA);
		expect(normalizeBlurData({ blockSize: 9999 }).blockSize).toBe(MAX_BLUR_BLOCK_SIZE);
	});

	it("averages twice as many pixels on a 4K recording as on a 1080p one", () => {
		expect(blurBlockPx(DEFAULT_BLUR_DATA, 2160)).toBe(2 * blurBlockPx(DEFAULT_BLUR_DATA, 1080));
		// A small area recording is not a scaled-down screen, so it gets no less.
		expect(blurBlockPx(DEFAULT_BLUR_DATA, 300)).toBe(DEFAULT_BLUR_DATA.blockSize);
	});
});

describe("moving blur", () => {
	it("stays put until it is told to follow, then travels between its points", () => {
		expect(blurRectAt(withBlurRect(still, 3000, box(50)), 1000)).toEqual(box(50));

		const following = setBlurFollows(still, true, 1000);
		const moving = withBlurRect(following, 3000, box(50));
		expect(blurRectAt(moving, 0)).toEqual(box(10));
		expect(blurRectAt(moving, 2000)).toEqual(box(30));
		expect(blurRectAt(moving, 9000)).toEqual(box(50));
	});

	it("adjusts the point under the playhead rather than adding one next to it", () => {
		const moving = withBlurRect(setBlurFollows(still, true, 1000), 1020, box(40));
		expect(moving.keyframes).toEqual([{ timeMs: 1000, ...box(40) }]);
	});

	it("keeps the current place when following is switched off", () => {
		const moving = withBlurRect(setBlurFollows(still, true, 1000), 3000, box(50));
		const stopped = setBlurFollows(moving, false, 2000);
		expect(stopped.keyframes).toBeUndefined();
		expect(stopped.position.x).toBe(30);
	});

	it("carries its points along when moved, and leaves them when trimmed", () => {
		const moving = withBlurRect(setBlurFollows(still, true, 1000), 3000, box(50));
		const times = (region: AnnotationRegion) => region.keyframes?.map((point) => point.timeMs);
		expect(times(withSpan(moving, 2000, 6000))).toEqual([2000, 4000]);
		expect(times(withSpan(moving, 2000, 5000))).toEqual([1000, 3000]);
	});

	it("never loses its last point", () => {
		const one = setBlurFollows(still, true, 1000);
		expect(removeBlurKeyframe(one, 1000).keyframes).toHaveLength(1);
	});

	it("covers the frame just before and after its span", () => {
		expect(isBlurActive(still, 967)).toBe(true);
		expect(isBlurActive(still, 5033)).toBe(true);
		expect(isBlurActive(still, 800)).toBe(false);
	});
});
