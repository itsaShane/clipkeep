import { describe, expect, it } from "vitest";
import {
	type AnnotationDoc,
	boundsOf,
	clampToImage,
	commit,
	constrain,
	cutShapes,
	cutStarts,
	EMPTY_DOC,
	newHistory,
	nextStepNumber,
	redo,
	removeShape,
	resizeRect,
	type Shape,
	screenshotAt,
	shapeAt,
	undo,
} from "../annotate/model";
import { mosaicBlockSize } from "../annotate/render";
import { regionToFrameRect } from "../cropStream";
import { toFileUrl } from "../fileUrl";
import { captureBaseName, isCaptureName, sanitizeFileName } from "../names";
import {
	acceleratorFromKeyEvent,
	DEFAULT_HOTKEYS,
	formatAccelerator,
	normalizeSettings,
} from "../settings";

const step = (id: string, number: number): Shape => ({
	id,
	type: "step",
	number,
	x: 10,
	y: 10,
	size: 5,
	color: "#ff0000",
});
const box = (id: string, type: "rect" | "blur"): Shape => ({
	id,
	type,
	x: 10,
	y: 10,
	width: 100,
	height: 60,
	size: 4,
	color: "#ff0000",
});

describe("screenshot annotations", () => {
	it("numbers steps upwards and closes the gap when one is removed", () => {
		const shapes = [step("a", 1), step("b", 2), step("c", 3)];
		expect(nextStepNumber(shapes)).toBe(4);
		expect(removeShape(shapes, "b")).toEqual([step("a", 1), step("c", 2)]);
	});

	it("lets a click through a hollow box but not through a blur", () => {
		const inside = { x: 60, y: 40 };
		expect(shapeAt([box("under", "blur"), box("over", "rect")], inside, 2)?.id).toBe("under");
		expect(shapeAt([box("over", "rect")], { x: 10, y: 40 }, 2)?.id).toBe("over");
		expect(shapeAt([box("over", "rect")], { x: 300, y: 40 }, 2)).toBeNull();
	});

	it("flips a box dragged past its opposite corner", () => {
		const rect = { x: 10, y: 10, width: 20, height: 20 };
		expect(resizeRect(rect, "se", { x: 0, y: 5 })).toEqual({ x: 0, y: 5, width: 10, height: 5 });
	});

	it("keeps a crop inside the image in whole pixels", () => {
		const crop = clampToImage({ x: -5, y: 10.4, width: 500, height: 20 }, 200, 100);
		expect(crop).toEqual({ x: 0, y: 10, width: 200, height: 20 });
	});

	it("snaps lines to 45 degrees and boxes to squares", () => {
		const line = constrain({ x: 0, y: 0 }, { x: 100, y: 6 }, "arrow");
		expect(line.y).toBeCloseTo(0);
		expect(constrain({ x: 0, y: 0 }, { x: -30, y: 10 }, "rect")).toEqual({ x: -30, y: 30 });
	});

	it("measures a pen stroke with very many points", () => {
		const points = Array.from({ length: 200_000 }, (_, x) => ({ x, y: 1 }));
		const stroke: Shape = { id: "p", type: "pen", points, size: 2, color: "#000000" };
		expect(boundsOf(stroke).width).toBe(199_999);
	});

	it("undoes and redoes, and forgets the redo after a new change", () => {
		const one: AnnotationDoc = { ...EMPTY_DOC, shapes: [step("a", 1)] };
		const two: AnnotationDoc = { ...EMPTY_DOC };
		const start = newHistory();
		const after = commit(start, one);
		expect(undo(after).present).toBe(start.present);
		expect(redo(undo(after)).present).toBe(one);
		expect(redo(commit(undo(after), two)).present).toBe(two);
	});

	it("cuts shapes down to a crop, and never makes a blur finer", () => {
		const area = { x: 0, y: 50, width: 400, height: 100 };
		const cut = (shape: Shape) => cutShapes([shape], area, () => 24);
		expect(cut(box("b", "blur"))).toEqual([
			{ ...box("b", "blur"), y: 0, width: 100, height: 20, minBlock: 24 },
		]);
		expect(cut({ ...box("b", "blur"), y: 200 } as Shape)).toEqual([]);
		// Other shapes stay whole when any of them can be seen.
		expect(cut(box("r", "rect"))).toEqual([{ ...box("r", "rect"), y: -40 }]);
		expect(cut(step("s", 1))).toEqual([]);
		const level = { id: "l", type: "line", size: 4, color: "#ff0000" } as const;
		const at = (y: number): Shape => ({ ...level, from: { x: 0, y }, to: { x: 90, y } });
		expect(cut(at(60))).toEqual([at(10)]);
		expect(cut(at(20))).toEqual([]);
	});

	it("knows where each screenshot in a picture begins", () => {
		expect(cutStarts([0, 300, 900], { x: 0, y: 200, width: 10, height: 500 })).toEqual([0, 100]);
		const sheet = {
			picture: { height: 1000 } as HTMLCanvasElement,
			starts: [0, 300],
			shortSide: 1,
		};
		expect(screenshotAt(sheet, 100)).toEqual({ top: 0, bottom: 300 });
		expect(screenshotAt(sheet, 300)).toEqual({ top: 300, bottom: 1000 });
	});

	it("uses blocks big enough to swallow a line of text", () => {
		// A 20px line of text blurred tightly still ends up only a couple of blocks tall.
		expect(20 / mosaicBlockSize({ x: 0, y: 0, width: 200, height: 20 }, 1080)).toBeLessThan(3);
		expect(mosaicBlockSize({ x: 0, y: 0, width: 900, height: 700 }, 1080)).toBeGreaterThan(30);
	});
});

describe("area recording", () => {
	it("maps the chosen area onto frames of a scaled display, with even sizes for the encoder", () => {
		const rect = regionToFrameRect(
			{ x: 100, y: 50, width: 301, height: 201 },
			{ width: 1000, height: 500 },
			{ width: 2000, height: 1000 },
		);
		expect(rect.x).toBe(200);
		expect(rect.y).toBe(100);
		expect(rect.width % 2).toBe(0);
		expect(rect.height % 2).toBe(0);
		expect(Math.abs(rect.width - 602)).toBeLessThanOrEqual(2);
	});

	it("never takes in anything outside the chosen area", () => {
		const region = { x: 100.4, y: 50.3, width: 301.3, height: 201.5 };
		const rect = regionToFrameRect(
			region,
			{ width: 1000, height: 500 },
			{ width: 1250, height: 625 },
		);
		expect(rect.x).toBeGreaterThanOrEqual(region.x * 1.25);
		expect(rect.y).toBeGreaterThanOrEqual(region.y * 1.25);
		expect(rect.x + rect.width).toBeLessThanOrEqual((region.x + region.width) * 1.25);
		expect(rect.y + rect.height).toBeLessThanOrEqual((region.y + region.height) * 1.25);
	});

	it("never reaches outside the frame", () => {
		const rect = regionToFrameRect(
			{ x: 900, y: 400, width: 100, height: 100 },
			{ width: 1000, height: 500 },
			{ width: 1501, height: 751 },
		);
		expect(rect.x + rect.width).toBeLessThanOrEqual(1501);
		expect(rect.y + rect.height).toBeLessThanOrEqual(751);
	});
});

describe("names and paths", () => {
	it("makes names that are valid on Windows", () => {
		expect(captureBaseName("Screenshot", new Date(2026, 0, 2, 3, 4, 5))).not.toMatch(
			/[<>:"/\\|?*]/,
		);
		expect(sanitizeFileName('a/b:c*?"<>|')).not.toMatch(/[<>:"/\\|?*]/);
	});

	it("builds file URLs for Windows, network and Mac paths", () => {
		expect(toFileUrl("C:\\Users\\a b\\#1.png")).toBe("file:///C:/Users/a%20b/%231.png");
		expect(toFileUrl("\\\\server\\share\\x.png")).toBe("file://server/share/x.png");
		expect(toFileUrl("/Users/a b/x.png")).toBe("file:///Users/a%20b/x.png");
	});
});

describe("settings", () => {
	it("falls back to defaults for anything broken in the file", () => {
		const settings = normalizeSettings({ hotkeys: { recordArea: 5 }, countdownSeconds: 99 }, "/v");
		expect(settings.hotkeys).toEqual(DEFAULT_HOTKEYS);
		expect([0, 3]).toContain(settings.countdownSeconds);
	});

	it("never removes captures unless a known number of days is chosen", () => {
		const days = (removeRecordingsAfterDays: unknown) =>
			normalizeSettings({ removeRecordingsAfterDays }, "/v").removeRecordingsAfterDays;
		expect(normalizeSettings({}, "/v")).toMatchObject({
			removeRecordingsAfterDays: 0,
			removeScreenshotsAfterDays: 0,
			removeForGood: false,
		});
		expect([30, 365, 1, -30, "30", null, Number.NaN].map(days)).toEqual([30, 365, 0, 0, 0, 0, 0]);
	});

	it("knows the names that it gives by itself", () => {
		const own = captureBaseName("Recording", new Date());
		expect([own, `${own} (2)`, `${own} edited`, `${own} edited (3)`].every(isCaptureName)).toBe(
			true,
		);
		const others = ["Holiday", `My ${own}`, `${own} for Sam`, "Screenshot", "Recording 2026"];
		expect(others.some(isCaptureName)).toBe(false);
	});

	it("leaves the Print Screen key alone unless a known choice was made", () => {
		const choice = (printScreen: unknown) => normalizeSettings({ printScreen }, "/v").printScreen;
		expect(choice("screenshotArea")).toBe("screenshotArea");
		for (const wrong of [undefined, "toString", "", 1, null]) expect(choice(wrong)).toBe("windows");
	});

	it("remembers only a real extension version", () => {
		const seen = (extensionSeen: unknown) =>
			normalizeSettings({ extensionSeen }, "/v").extensionSeen;
		expect(seen("0.3.0")).toBe("0.3.0");
		for (const wrong of ["", "0.3.0<b>", "1.2.3.4.5", 3, null]) expect(seen(wrong)).toBe("");
	});

	it("needs a modifier for a hotkey, and shows it the way each system does", () => {
		const key = (init: object) =>
			({
				key: "5",
				code: "Digit5",
				ctrlKey: false,
				altKey: false,
				shiftKey: false,
				metaKey: false,
				...init,
			}) as KeyboardEvent;
		expect(acceleratorFromKeyEvent(key({}), false)).toBeNull();
		const accelerator = acceleratorFromKeyEvent(key({ ctrlKey: true, altKey: true }), false);
		expect(accelerator).toBeTruthy();
		expect(formatAccelerator(accelerator ?? "", false)).toBe("Ctrl + Alt + 5");
	});
});
