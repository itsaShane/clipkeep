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
 * Drives the real app the way a person would. It needs a display it can capture, so on Linux run
 * it under Xvfb with a 1280x800 screen.
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAIN_JS = path.join(__dirname, "../../dist-electron/main.js");

let app: ElectronApplication;
let home: string;
let library: string;

const windowOf = async (type: string): Promise<Page> => {
	await expect
		.poll(() => app.windows().some((page) => page.url().includes(`windowType=${type}`)), {
			timeout: 20_000,
		})
		.toBe(true);
	const page = app.windows().find((candidate) => candidate.url().includes(`windowType=${type}`));
	if (!page) throw new Error(`${type} window closed`);
	await page.waitForLoadState("domcontentloaded");
	return page;
};

const filesIn = (extension: string) =>
	fs.existsSync(library) ? fs.readdirSync(library).filter((name) => name.endsWith(extension)) : [];

const newFile = async (extension: string, before: string[]) => {
	await expect
		.poll(() => filesIn(extension).length, { timeout: 30_000 })
		.toBeGreaterThan(before.length);
	const name = filesIn(extension).find((candidate) => !before.includes(candidate));
	return path.join(library, name ?? "");
};

const drag = async (page: Page, from: [number, number], to: [number, number]) => {
	await page.mouse.move(...from);
	await page.mouse.down();
	await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
	await page.mouse.move(...to);
	// Letting go closes the selection window, sometimes before Playwright hears back from it.
	await page.mouse.up().catch((error: Error) => {
		if (!error.message.includes("has been closed")) throw error;
	});
};

/** Colour of one pixel of a picture, or of a video frame at a given time. */
const pixel = (file: string, x: number, y: number, at = 0): [number, number, number] => {
	const seek = at > 0 ? ["-ss", String(at)] : [];
	const raw = execFileSync("ffmpeg", [
		"-v",
		"error",
		...seek,
		"-i",
		file,
		"-frames:v",
		"1",
		"-vf",
		`format=rgb24,crop=1:1:${x}:${y}`,
		"-f",
		"rawvideo",
		"-",
	]);
	return [raw[0], raw[1], raw[2]];
};

const probe = (file: string) =>
	JSON.parse(
		execFileSync("ffprobe", [
			"-v",
			"error",
			"-show_streams",
			"-show_format",
			"-of",
			"json",
			file,
		]).toString(),
	);

const near = (actual: number[], wanted: number[], slack = 24) =>
	actual.every((value, index) => Math.abs(value - wanted[index]) <= slack);

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "clipkeep-e2e-"));
	app = await electron.launch({
		args: [MAIN_JS, "--no-sandbox", "--enable-unsafe-swiftshader"],
		env: {
			...(process.env as Record<string, string>),
			HOME: home,
			XDG_CONFIG_HOME: path.join(home, "config"),
			HEADLESS: "false",
		},
	});
	app.process().stderr?.on("data", (data) => process.env.VERBOSE && process.stderr.write(data));
	app.process().stdout?.on("data", (data) => process.env.VERBOSE && process.stdout.write(data));
	const hud = await windowOf("hud-overlay");
	library = (await hud.evaluate(() => window.clipkeep.getSettings())).settings.libraryDir;

	// Something to capture: red, green, blue and white quarters with a ticking counter.
	await app.evaluate(async ({ BrowserWindow }) => {
		const win = new BrowserWindow({
			x: 0,
			y: 0,
			width: 1280,
			height: 800,
			frame: false,
			show: true,
			title: "target",
		});
		const page = `<body style="margin:0;height:100vh;display:grid;grid-template:1fr 1fr/1fr 1fr">
			<div style="background:#f00"></div><div style="background:#0f0"></div>
			<div style="background:#00f"></div><div style="background:#fff"></div>
			<b id=n style="position:fixed;left:900px;top:560px;font:80px sans-serif"></b>
			<script>let i=0;setInterval(()=>{n.textContent=i++},50)</script>`;
		await win.loadURL(`data:text/html,${encodeURIComponent(page)}`);
		win.showInactive();
	});
	await hud.waitForTimeout(500);
});

test.afterAll(async () => {
	await app?.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined);
	fs.rmSync(home, { recursive: true, force: true });
});

test("saves an area screenshot, then hides part of it for good", async () => {
	const hud = await windowOf("hud-overlay");
	await hud.getByTestId("launch-screenshot-button").click();
	const overlay = await windowOf("area-overlay");
	await overlay.getByTestId("area-overlay").waitFor();
	// 400x300 around the middle of the screen, so all four colours are in it.
	await drag(overlay, [440, 250], [840, 550]);

	const file = await newFile(".png", []);
	const { width, height } = probe(file).streams[0];
	expect([width, height]).toEqual([400, 300]);
	expect(pixel(file, 10, 10)).toEqual([255, 0, 0]);
	expect(pixel(file, 390, 10)).toEqual([0, 255, 0]);
	expect(pixel(file, 10, 290)).toEqual([0, 0, 255]);

	const popup = await windowOf("saved-popup");
	await popup.getByTestId("popup-edit").click();
	const annotator = await windowOf("annotate");
	const canvas = annotator.getByTestId("annotate-canvas");
	await expect(canvas).toBeVisible();
	const bounds = await canvas.boundingBox();
	if (!bounds) throw new Error("no canvas");
	const at = (x: number, y: number): [number, number] => [
		bounds.x + (x * bounds.width) / 400,
		bounds.y + (y * bounds.height) / 300,
	];
	await annotator.getByTestId("tool-redact").click();
	await drag(annotator, at(20, 20), at(120, 80));
	await annotator.getByTestId("tool-blur").click();
	await drag(annotator, at(150, 100), at(250, 140));
	await annotator.getByTestId("tool-step").click();
	await annotator.mouse.click(...at(40, 250));
	await annotator.getByTestId("tool-text").click();
	await annotator.mouse.click(...at(80, 250));
	await annotator.keyboard.type("Look here");
	await annotator.getByTestId("annotate-save").click();
	await expect(annotator.getByText("Saved and copied, ready to paste")).toBeVisible();

	expect(filesIn(".png")).toHaveLength(1);
	expect(near(pixel(file, 60, 50), [17, 19, 24])).toBe(true);
	expect(pixel(file, 10, 10)).toEqual([255, 0, 0]);
	// The middle of the blur straddles red and green, so its blocks are a mix or a flat colour.
	expect(pixel(file, 40, 235)).not.toEqual([0, 0, 255]);
	if (process.env.SHOTS) {
		await annotator.screenshot({ path: path.join(process.env.SHOTS, "annotator.png") });
		fs.copyFileSync(file, path.join(process.env.SHOTS, "annotated.png"));
	}
	await annotator.close();
});

test("records an area and quick saves it as an MP4", async () => {
	const hud = await windowOf("hud-overlay");
	await hud.getByTestId("launch-record-area-button").click();
	const overlay = await windowOf("area-overlay");
	await overlay.getByTestId("area-overlay").waitFor();
	await drag(overlay, [440, 250], [840, 550]);
	await expect
		.poll(() => app.windows().some((page) => page.url().includes("area-overlay")))
		.toBe(false);
	await hud.waitForTimeout(3500);
	if (process.env.SHOTS) {
		execFileSync("import", ["-window", "root", path.join(process.env.SHOTS, "recording.png")]);
	}
	await app.evaluate(({ BrowserWindow }) => {
		for (const win of BrowserWindow.getAllWindows()) {
			if (win.webContents.getURL().includes("hud-overlay")) {
				win.webContents.send("stop-recording-from-tray");
			}
		}
	});

	const file = await newFile(".mp4", []);
	const popup = await windowOf("saved-popup");
	await expect(popup.getByTestId("popup-edit")).toBeVisible();
	const info = probe(file);
	const video = info.streams.find(
		(stream: { codec_type: string }) => stream.codec_type === "video",
	);
	expect([video.width, video.height]).toEqual([400, 300]);
	expect(Number(info.format.duration)).toBeGreaterThan(2);
	expect(Number(info.format.duration)).toBeLessThan(6);
	expect(near(pixel(file, 20, 20, 1), [255, 0, 0])).toBe(true);
	expect(near(pixel(file, 380, 20, 1), [0, 255, 0])).toBe(true);
	expect(near(pixel(file, 20, 280, 1), [0, 0, 255])).toBe(true);
	if (process.env.SHOTS) {
		await popup.waitForTimeout(800);
		await popup.screenshot({ path: path.join(process.env.SHOTS, "popup.png") });
	}
});

test("shows both captures in the library", async () => {
	const hud = await windowOf("hud-overlay");
	await hud.getByTestId("launch-library-button").click();
	const page = await windowOf("library");
	await expect(page.getByTestId("library-item")).toHaveCount(2);
	await page.waitForTimeout(800);
	if (process.env.SHOTS) {
		await page.screenshot({ path: path.join(process.env.SHOTS, "library.png") });
		await page.getByTestId("library-settings-tab").click();
		await page.screenshot({ path: path.join(process.env.SHOTS, "settings.png") });
	}
});
