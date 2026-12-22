import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	type ElectronApplication,
	_electron as electron,
	expect,
	type Page,
	test,
} from "@playwright/test";

/**
 * A blur followed by a zoom. The zoom may only move the picture inside its own piece on the
 * timeline, and the blur has to keep hiding the same content before, during and after it.
 */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SECONDS = 5;
test.describe.configure({ mode: "serial" });
let app: ElectronApplication;
let home: string;

const windowOf = async (type: string): Promise<Page> => {
	const find = () => app.windows().find((page) => page.url().includes(`windowType=${type}`));
	await expect.poll(() => Boolean(find()), { timeout: 20_000 }).toBe(true);
	const page = find();
	if (!page) throw new Error(`${type} window closed`);
	await page.waitForLoadState("domcontentloaded");
	return page;
};

/** What the preview shows: bright green pixels are the secret, blue ones are the recording. */
const look = async (editor: Page) => {
	const clip = await editor.locator("canvas").first().boundingBox();
	if (!clip) throw new Error("no preview");
	const png = await editor.screenshot({ clip });
	const raw = execFileSync(
		"ffmpeg",
		["-v", "error", "-i", "-", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
		{ input: png, maxBuffer: 2 ** 28 },
	);
	let secret = 0;
	let recording = 0;
	for (let i = 0; i < raw.length; i += 3) {
		const [r, g, b] = [raw[i], raw[i + 1], raw[i + 2]];
		if (r < 90 && g > 180 && b < 90) secret++;
		if (r < 60 && b > 120) recording++;
	}
	return { secret, recording: recording / (raw.length / 3) };
};

test.beforeAll(async () => {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "clipkeep-zoom-"));
	const library = path.join(home, "Videos", "ClipKeep");
	fs.mkdirSync(library, { recursive: true });
	execFileSync("ffmpeg", [
		...["-v", "error", "-f", "lavfi", "-i", `color=c=0x1040a0:s=640x360:r=30:d=${SECONDS}`],
		...["-f", "lavfi", "-i", `color=c=0x00ff00:s=80x60:r=30:d=${SECONDS}`],
		...["-filter_complex", "[1]drawgrid=w=8:h=8:t=2:c=black[p];[0][p]overlay=280:150"],
		...["-pix_fmt", "yuv420p", "-c:v", "libx264", "-g", "15", path.join(library, "secret.mp4")],
	]);
	app = await electron.launch({
		args: [path.join(ROOT, "dist-electron/main.js"), "--no-sandbox", "--enable-unsafe-swiftshader"],
		env: {
			...(process.env as Record<string, string>),
			HOME: home,
			XDG_CONFIG_HOME: path.join(home, "config"),
			HEADLESS: "false",
		},
	});
});

test.afterAll(async () => {
	await app?.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined);
	fs.rmSync(home, { recursive: true, force: true });
});

test("a zoom stays inside its piece and never uncovers a blur", async () => {
	test.setTimeout(90_000);
	const hud = await windowOf("hud-overlay");
	await hud.evaluate(
		(file) => window.clipkeep.editItem(file),
		path.join(home, "Videos", "ClipKeep", "secret.mp4"),
	);
	const editor = await windowOf("editor");
	await expect(editor.getByText("Loading video...")).not.toBeVisible({ timeout: 15_000 });
	await editor.waitForTimeout(1500);
	const seek = async (seconds: number) => {
		await editor.evaluate((time) => {
			const video = document.querySelector("video");
			if (video) video.currentTime = time;
		}, seconds);
		await editor.waitForTimeout(500);
	};

	await seek(0.5);
	expect((await look(editor)).secret).toBeGreaterThan(500);
	await editor.keyboard.press("b");
	await seek(1.5);
	await editor.keyboard.press("z");
	await editor.waitForTimeout(300);
	// While a zoom is selected the paused picture stays still, so that it can be aimed.
	await editor.getByText("Blur 1").click();

	// The zoom runs from 1.5 to 4 seconds.
	const seen: Record<string, Awaited<ReturnType<typeof look>>> = {};
	for (const time of [0, 1, 1.45, 1.9, 2.7, 3.6, 4.1, 4.9]) {
		await seek(time);
		seen[time] = await look(editor);
		if (process.env.SHOTS) {
			await editor.screenshot({ path: path.join(process.env.SHOTS, `zoom-blur-${time}.png`) });
		}
	}
	const still = seen[0].recording;
	expect(Object.values(seen).map((view) => view.secret)).toEqual(Array(8).fill(0));
	for (const time of [1, 1.45, 4.1, 4.9]) {
		expect(seen[time].recording, `picture at ${time}s`).toBeCloseTo(still, 2);
	}
	expect(seen[2.7].recording).toBeGreaterThan(still + 0.1);

	await seek(0);
	await editor.keyboard.press("Space");
	let frames = 0;
	while (await editor.evaluate(() => !document.querySelector("video")?.paused)) {
		expect((await look(editor)).secret).toBe(0);
		frames++;
	}
	expect(frames).toBeGreaterThan(3);
});

test("the zoom square can be dragged and resized", async () => {
	const editor = await windowOf("editor");
	await editor.getByText("1.80×").last().click();
	const square = editor.getByTestId("zoom-box");
	const bounds = async () => {
		const box = await square.boundingBox();
		if (!box) throw new Error("no zoom square");
		return box;
	};
	const drag = async (x: number, y: number, dx: number, dy: number) => {
		await editor.mouse.move(x, y);
		await editor.mouse.down();
		await editor.mouse.move(x + dx, y + dy, { steps: 6 });
		await editor.mouse.up();
		await editor.waitForTimeout(100);
	};
	const start = await bounds();
	const right = start.x + start.width;
	const bottom = start.y + start.height;

	// Moving it from near one corner must not make it jump to the mouse.
	await drag(start.x + 40, start.y + 40, 30, 20);
	const moved = await bounds();
	expect(moved.x - start.x).toBeCloseTo(30, 0);
	expect(moved.y - start.y).toBeCloseTo(20, 0);
	expect(moved.width).toBeCloseTo(start.width, 0);
	await editor.keyboard.press("Control+z");
	await expect.poll(async () => (await bounds()).x).toBeCloseTo(start.x, 0);

	// A corner resizes it: the opposite corner stays, the shape stays, and the level follows.
	const shape = start.width / start.height;
	await drag(start.x + 12, start.y + 12, start.width / 2, start.height / 2);
	const small = await bounds();
	expect(small.width).toBeCloseTo(start.width / 2, -1);
	expect(small.width / small.height).toBeCloseTo(shape, 1);
	expect(small.x + small.width).toBeCloseTo(right, -0.5);
	expect(small.y + small.height).toBeCloseTo(bottom, -0.5);
	await expect(editor.getByText("3.60×").first()).toBeVisible();
	if (process.env.SHOTS) {
		await editor.screenshot({ path: path.join(process.env.SHOTS, "zoom-square.png") });
	}
	await editor.keyboard.press("Control+z");
	await expect.poll(async () => (await bounds()).width).toBeCloseTo(start.width, 0);

	// As large as the picture allows, and its handles can still be reached there.
	await drag(start.x + 12, start.y + 12, -900, -900);
	const large = await bounds();
	expect(large.width).toBeGreaterThan(start.width);
	await drag(large.x + 12, large.y + 12, large.width / 2, large.height / 2);
	expect((await bounds()).width).toBeLessThan(large.width * 0.6);

	// It is out of the way while the video plays, also when that starts over from the end.
	expect(await editor.evaluate(() => document.querySelector("video")?.ended)).toBe(true);
	await editor.keyboard.press("Space");
	await expect(square).toBeHidden();
});
