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
 * The promise that matters most: what was blurred in the editor can't be seen in the exported
 * file. The recording has a "secret" patch of bright green stripes sliding across a blue page.
 * Averaged together the stripes are dark green, so any bright green pixel in the export is a leak.
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAIN_JS = path.join(__dirname, "../../dist-electron/main.js");
const SIZE = { width: 640, height: 360 };

let app: ElectronApplication;
let home: string;

const windowOf = async (type: string): Promise<Page> => {
	const find = () =>
		app.windows().find((candidate) => candidate.url().includes(`windowType=${type}`));
	await expect.poll(() => Boolean(find()), { timeout: 20_000 }).toBe(true);
	const page = find();
	if (!page) throw new Error(`${type} window closed`);
	await page.waitForLoadState("domcontentloaded");
	return page;
};

/** Count bright green pixels in each exported frame. */
const leaks = (file: string): number[] => {
	const raw = execFileSync(
		"ffmpeg",
		["-v", "error", "-i", file, "-vf", "fps=15,format=rgb24", "-f", "rawvideo", "-"],
		{ maxBuffer: 2 ** 31 - 1 },
	);
	const probe = JSON.parse(
		execFileSync("ffprobe", ["-v", "error", "-show_streams", "-of", "json", file]).toString(),
	);
	const { width, height } = probe.streams[0];
	const frameBytes = width * height * 3;
	const counts: number[] = [];
	for (let start = 0; start + frameBytes <= raw.length; start += frameBytes) {
		let count = 0;
		for (let i = start; i < start + frameBytes; i += 3) {
			if (raw[i] < 90 && raw[i + 1] > 180 && raw[i + 2] < 90) count++;
		}
		counts.push(count);
	}
	return counts;
};

test.beforeAll(async () => {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "clipkeep-blur-"));
	const library = path.join(home, "Videos", "ClipKeep");
	fs.mkdirSync(library, { recursive: true });
	// Stripes 8px wide in a 96x60 patch that slides from x=100 to x=300 over two seconds.
	execFileSync("ffmpeg", [
		"-v",
		"error",
		"-f",
		"lavfi",
		"-i",
		`color=c=0x2040c0:s=${SIZE.width}x${SIZE.height}:r=30:d=2`,
		"-f",
		"lavfi",
		"-i",
		"color=c=black:s=96x60:r=30:d=2,format=rgb24,geq=r=0:g='if(lt(mod(X,16),8),255,0)':b=0",
		"-filter_complex",
		"[0][1]overlay=x='100+100*t':y=150,format=yuv420p",
		"-c:v",
		"libx264",
		"-crf",
		"10",
		path.join(library, "secret.mp4"),
	]);
	app = await electron.launch({
		args: [
			MAIN_JS,
			"--no-sandbox",
			"--enable-unsafe-swiftshader",
			...(process.env.EXTRA_ARGS?.split(" ") ?? []),
		],
		env: {
			...(process.env as Record<string, string>),
			HOME: home,
			XDG_CONFIG_HOME: path.join(home, "config"),
			HEADLESS: "false",
		},
	});
	app.process().stderr?.on("data", (data) => process.env.VERBOSE && process.stderr.write(data));
	app.process().stdout?.on("data", (data) => process.env.VERBOSE && process.stdout.write(data));
});

test.afterAll(async () => {
	await app?.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined);
	fs.rmSync(home, { recursive: true, force: true });
});

test("a blur that follows moving content hides it in the exported file, zoomed or not", async () => {
	test.setTimeout(120_000);
	const hud = await windowOf("hud-overlay");
	const source = path.join(home, "Videos", "ClipKeep", "secret.mp4");
	expect(Math.min(...leaks(source))).toBeGreaterThan(1500);

	await hud.evaluate((file) => window.clipkeep.editItem(file), source);
	const editor = await windowOf("editor");
	editor.on("console", (line) => process.env.VERBOSE && console.log("[editor]", line.text()));
	const uncaught: string[] = [];
	editor.on("console", (line) => line.text().startsWith("Uncaught") && uncaught.push(line.text()));
	await expect(editor.getByText("Loading video...")).not.toBeVisible({ timeout: 15_000 });
	await editor.waitForTimeout(1500);

	const seek = async (seconds: number) => {
		await editor.evaluate((time) => {
			const video = document.querySelector("video");
			if (video) video.currentTime = time;
		}, seconds);
		await editor.waitForTimeout(400);
	};

	await editor.keyboard.press("b");
	await editor.getByText("Keep it for the whole video").click();
	const box = editor.getByTestId("blur-box");
	await expect(box).toBeVisible();

	/** Drag the box so that it covers the patch, wherever the patch is at this time. */
	const coverPatchAt = async (seconds: number) => {
		await seek(seconds);
		const bounds = await box.boundingBox();
		if (!bounds) throw new Error("no blur box");
		// The new box is 30% x 20% of the frame, which tells us where the frame is on screen.
		const scale = bounds.width / (0.3 * SIZE.width);
		const left = await box.evaluate((element) => Number.parseFloat(element.style.left));
		const top = await box.evaluate((element) => Number.parseFloat(element.style.top));
		const rect = await editor.evaluate(() => {
			const element = document.querySelector<HTMLElement>("[data-testid=blur-box]");
			return element?.parentElement?.getBoundingClientRect().toJSON();
		});
		const start = framePosition ?? {
			// Before the first drag the box is centred, at 35% across and 40% down.
			x: rect.x + left - 0.35 * SIZE.width * scale,
			y: rect.y + top - 0.4 * SIZE.height * scale,
		};
		framePosition = start;
		const wantedX = start.x + (100 + 100 * seconds - 48) * scale;
		const wantedY = start.y + (150 - 6) * scale;
		const grip = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
		await editor.mouse.move(grip.x, grip.y);
		await editor.mouse.down();
		await editor.mouse.move(grip.x + (wantedX - bounds.x) / 2, grip.y);
		await editor.mouse.move(grip.x + wantedX - bounds.x, grip.y + wantedY - bounds.y);
		await editor.mouse.up();
	};
	let framePosition: { x: number; y: number } | null = null;

	await coverPatchAt(0);
	await editor.getByTestId("blur-follow").click();
	await coverPatchAt(1.95);
	await seek(1);
	if (process.env.SHOTS) {
		await editor.screenshot({ path: path.join(process.env.SHOTS, "blur-editor.png") });
	}

	// A zoom in the middle of it moves the content on screen, and the blur has to move with it.
	await seek(0.4);
	await editor.keyboard.press("z");
	await editor.waitForTimeout(300);
	await seek(0.7);
	if (process.env.SHOTS) {
		await editor.screenshot({ path: path.join(process.env.SHOTS, "blur-zoom.png") });
	}

	// And a numbered step and a spotlight on top, to see them come through the export.
	await seek(1.2);
	await editor.keyboard.press("a");
	await editor.getByRole("tab", { name: "Shape" }).click();
	await editor.getByTestId("figure-spotlight").click();
	await editor.waitForTimeout(300);
	if (process.env.SHOTS) {
		await editor.screenshot({ path: path.join(process.env.SHOTS, "spotlight.png") });
	}

	const output = path.join(home, "export.mp4");
	await app.evaluate(({ ipcMain }, target) => {
		ipcMain.removeHandler("pick-export-save-path");
		ipcMain.handle("pick-export-save-path", () => ({
			success: true,
			path: target,
			canceled: false,
		}));
		ipcMain.removeHandler("write-export-to-path");
		ipcMain.handle("write-export-to-path", (_event, buffer: ArrayBuffer) => {
			(globalThis as Record<string, unknown>).__export = Buffer.from(buffer).toString("base64");
			return { success: true, path: target };
		});
	}, output);
	await editor.getByTestId("panel-back").click();
	await editor.getByTestId("testId-export-panel-button").click();
	await editor.getByTestId("testId-mp4-format-button").click();
	await editor.getByRole("button", { name: /^Source/ }).click();
	await editor.getByTestId("testId-export-button").click();
	if (process.env.SHOTS) {
		await editor.waitForTimeout(3000);
		await editor.screenshot({ path: path.join(process.env.SHOTS, "exporting.png") });
	}
	const exported = () =>
		app.evaluate(() => (globalThis as Record<string, unknown>).__export as string | undefined);
	await expect.poll(async () => Boolean(await exported()), { timeout: 90_000 }).toBe(true);
	fs.writeFileSync(output, Buffer.from((await exported()) ?? "", "base64"));

	// An error while drawing stops the preview for good, so it has to survive the export closing.
	await seek(0.3);
	await seek(1.5);
	expect(uncaught).toEqual([]);
	if (process.env.SHOTS) fs.copyFileSync(output, path.join(process.env.SHOTS, "blur-export.mp4"));

	const counts = leaks(output);
	expect(counts.length).toBeGreaterThan(20);
	expect(Math.max(...counts)).toBe(0);
});
