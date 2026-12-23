import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { endApp, filesIn, isPicking, launchApp, libraryIn, makeHome, windowOf } from "./launch";

/** Several screenshots in one picture. The screen is an Xvfb one of 1440x900. */

let app: ElectronApplication;
let hud: Page;
let home: string;
let file: string;
let editor: Page;

const annotatorShows = () =>
	app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()
			.find((win) => win.webContents.getURL().includes("windowType=annotate"))
			?.isVisible(),
	);
const canvas = () => editor.getByTestId("annotate-canvas");
const size = () =>
	canvas().evaluate((element: HTMLCanvasElement) => [element.width, element.height]);
/** Where a point of the picture is on screen. */
const at = async (x: number, y: number): Promise<[number, number]> => {
	const box = await canvas().boundingBox();
	const [width, height] = await size();
	if (!box) throw new Error("no canvas");
	return [box.x + (x * box.width) / width, box.y + (y * box.height) / height];
};
const drag = async (from: [number, number], to: [number, number]) => {
	await editor.mouse.move(...(await at(...from)));
	await editor.mouse.down();
	await editor.mouse.move(...(await at(...to)), { steps: 3 });
	await editor.mouse.up();
};
const pixel = (x: number, y: number) => {
	const filter = `format=rgb24,crop=1:1:${x}:${y}`;
	const args = ["-v", "error", "-i", file, "-vf", filter, "-f", "rawvideo", "-"];
	return [...execFileSync("ffmpeg", args)];
};

const add = async () => {
	await editor.getByTestId("annotate-add").click();
	await expect.poll(() => isPicking(app)).toBe(true);
	expect(await annotatorShows()).toBe(false);
	return windowOf(app, "area-overlay");
};
const choose = async (overlay: Page, width: number, height: number) => {
	await overlay.mouse.move(100, 100);
	await overlay.mouse.down();
	await overlay.mouse.move(150, 150);
	await overlay.mouse.move(100 + width, 100 + height, { steps: 3 });
	// Letting go closes the window, sometimes before Playwright hears back from it.
	await overlay.mouse.up().catch(() => undefined);
	await expect.poll(annotatorShows).toBe(true);
};

test.beforeEach(async () => {
	home = makeHome();
	file = path.join(libraryIn(home), "shot.png");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const source = "color=c=red:s=400x300";
	execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", source, "-frames:v", "1", file]);
	({ app, hud } = await launchApp(home));
	// Something plain and blue to take a picture of.
	await app.evaluate(async ({ BrowserWindow }) => {
		const win = new BrowserWindow({ x: 0, y: 0, width: 1440, height: 900, frame: false });
		await win.loadURL("data:text/html,<body style='background:%2300f'>");
	});
	await hud.evaluate((target) => window.clipkeep.editItem(target), file);
	editor = await windowOf(app, "annotate");
	await expect(canvas()).toBeVisible();
	await expect.poll(size).toEqual([400, 300]);
});
test.afterEach(async () => {
	await endApp(app, home);
});

test("puts another screenshot directly below, in the same picture", async () => {
	await editor.getByTestId("tool-redact").click();
	await drag([20, 20], [120, 80]);
	await editor.getByTestId("tool-text").click();
	await editor.mouse.click(...(await at(150, 200)));
	await editor.keyboard.type("Typed before");

	await choose(await add(), 600, 200);
	await expect.poll(size).toEqual([600, 500]);
	await expect(editor.getByTestId("annotate-text-input")).toHaveCount(0);
	await editor.getByTestId("tool-redact").click();
	await drag([300, 350], [400, 450]);
	if (process.env.SHOTS) {
		await editor.screenshot({ path: path.join(process.env.SHOTS, "added.png") });
	}
	await editor.getByTestId("annotate-save").click();
	await expect(editor.getByText(/^Saved/)).toBeVisible();

	// The added one is only in this picture, not a file of its own.
	expect(filesIn(libraryIn(home), ".png")).toEqual(["shot.png"]);
	const isNear = (x: number, y: number, color: number[]) =>
		pixel(x, y).forEach((value, index) => expect(Math.abs(value - color[index])).toBeLessThan(4));
	isNear(10, 290, [254, 0, 0]);
	isNear(60, 50, [17, 19, 24]);
	isNear(500, 100, [255, 255, 255]);
	isNear(10, 302, [0, 0, 255]);
	isNear(590, 490, [0, 0, 255]);
	isNear(350, 400, [17, 19, 24]);
});

test("changing your mind leaves everything as it was", async () => {
	await editor.getByTestId("tool-text").click();
	await editor.mouse.click(...(await at(150, 200)));
	await editor.keyboard.type("Still typing");
	const overlay = await add();
	await overlay.keyboard.press("Escape").catch(() => undefined);
	await expect.poll(annotatorShows).toBe(true);
	await expect(editor.getByTestId("annotate-text-input")).toHaveValue("Still typing");
	await expect(editor.getByTestId("annotate-add")).toBeEnabled();
	expect(await size()).toEqual([400, 300]);
});

test("a crop stays cropped, and undo takes the added one away again", async () => {
	await editor.getByTestId("tool-crop").click();
	await drag([100, 50], [300, 250]);
	await choose(await add(), 200, 200);
	await expect.poll(size).toEqual([200, 400]);
	await editor.keyboard.press("Control+z");
	await expect.poll(size).toEqual([400, 300]);
	const shown = await canvas().evaluate((element) => {
		const frame = element.parentElement?.getBoundingClientRect();
		return frame && [Math.round(frame.width), Math.round(frame.height)];
	});
	expect(shown).toEqual([200, 200]);
	await editor.keyboard.press("Control+Shift+z");
	await expect.poll(size).toEqual([200, 400]);

	// It isn't saved yet, so closing asks first.
	await app.evaluate(({ BrowserWindow, dialog }) => {
		dialog.showMessageBoxSync = () => 0;
		BrowserWindow.getAllWindows()
			.find((win) => win.webContents.getURL().includes("windowType=annotate"))
			?.close();
	});
	expect(await annotatorShows()).toBe(true);
});

test("a tall picture is scrolled, and ends up at the newest screenshot", async () => {
	for (const height of [900, 1500, 2100]) {
		await choose(await add(), 1000, 600);
		await expect.poll(size).toEqual([1000, height]);
	}
	const stage = editor.getByTestId("annotate-stage");
	const scroll = () =>
		stage.evaluate((element) => ({
			left: element.scrollHeight - element.clientHeight - element.scrollTop,
			top: element.scrollTop,
		}));
	await expect.poll(async () => (await scroll()).left).toBeLessThan(2);
	expect((await scroll()).top).toBeGreaterThan(200);
	const box = await canvas().boundingBox();
	expect(box?.width).toBeGreaterThanOrEqual(499);
	// Drawing goes where the pointer is.
	await editor.getByTestId("tool-redact").click();
	await drag([100, 1900], [300, 2000]);
	const [r, g, b] = await canvas().evaluate((element: HTMLCanvasElement) => [
		...(element.getContext("2d")?.getImageData(200, 1950, 1, 1).data ?? []),
	]);
	expect([r, g, b]).toEqual([17, 19, 24]);
	if (process.env.SHOTS) {
		await editor.screenshot({ path: path.join(process.env.SHOTS, "added-tall.png") });
	}
});
