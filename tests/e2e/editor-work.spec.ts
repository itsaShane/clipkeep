import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import {
	endApp,
	isOpen,
	launchApp,
	libraryIn,
	makeClip,
	makeHome,
	makePicture,
	pickMenu,
	windowOf,
} from "./launch";

/** Work in the editors goes where the person thinks it goes, and is asked about before it's lost. */
let home: string;
let app: ElectronApplication;
let hud: Page;

test.beforeEach(async () => {
	home = makeHome();
	({ app, hud } = await launchApp(home));
});
test.afterEach(async () => {
	await endApp(app, home);
});

const chooseFile = (file: string) =>
	app.evaluate(({ dialog }, chosen) => {
		dialog.showOpenDialog = (async () => ({
			canceled: false,
			filePaths: [chosen],
		})) as typeof dialog.showOpenDialog;
		// As the real one does, it gives each kind of file its own ending.
		dialog.showSaveDialog = (async (...args: unknown[]) => {
			const [kind] = (args.at(-1) as Electron.SaveDialogOptions).filters ?? [];
			const filePath = chosen.replace(/\.\w+$/, `.${kind.extensions[0]}`);
			return { canceled: false, filePath };
		}) as typeof dialog.showSaveDialog;
	}, file);
const closeEditor = () =>
	app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()
			.find((win) => win.webContents.getURL().includes("windowType=editor"))
			?.close(),
	);
/** A button that closes its own window can be gone before the click is reported as done. */
const clickAndClose = (page: Page, name: string) =>
	page
		.getByRole("button", { name })
		.click()
		.catch((error: Error) => {
			if (!error.message.includes("has been closed")) throw error;
		});
const openVideo = async (file: string) => {
	await hud.evaluate((target) => window.clipkeep.editItem(target), file);
	const editor = await windowOf(app, "editor");
	await expect(editor.getByText("Loading video...")).not.toBeVisible({ timeout: 15_000 });
	await editor.waitForTimeout(1200);
	return editor;
};
const addBlur = async (editor: Page) => {
	await editor.keyboard.press("b");
	await expect(editor.getByText("Blur 1")).toBeVisible();
	await editor.waitForTimeout(400);
};
const startExport = async (editor: Page) => {
	await editor.getByTestId("testId-export-panel-button").click();
	await editor.getByTestId("testId-mp4-format-button").click();
	// Without a graphics card every frame takes a while, so make them small.
	await editor.getByRole("button", { name: /^720p/ }).click();
	await editor.getByTestId("testId-export-button").click();
};
const drag = async (page: Page, tool: string, from: number, to: number) => {
	const box = await page.getByTestId("annotate-canvas").boundingBox();
	if (!box) throw new Error("no canvas");
	const at = (part: number): [number, number] => [
		box.x + box.width * part,
		box.y + box.height * part,
	];
	await page.getByTestId(tool).click();
	await page.mouse.move(...at(from));
	await page.mouse.down();
	await page.mouse.move(...at((from + to) / 2));
	await page.mouse.move(...at(to));
	await page.mouse.up();
};

test("edits to an imported video are asked about", async () => {
	await chooseFile(makeClip(home, "Videos/holiday.mp4"));
	await hud.evaluate(() => window.electronAPI.switchToEditor()).catch(() => undefined);
	const editor = await windowOf(app, "editor");
	await editor.getByRole("button", { name: "Import Video File…" }).click();
	await expect(editor.locator("canvas").first()).toBeVisible();
	await editor.waitForTimeout(1500);
	await addBlur(editor);
	await closeEditor();
	await expect(editor.getByText("You have unsaved changes.")).toBeVisible();
	await clickAndClose(editor, "Discard & Close");
	await expect.poll(() => isOpen(app, "editor")).toBe(false);
});

test("an imported video without edits closes without a question", async () => {
	await chooseFile(makeClip(home, "Videos/holiday.mp4"));
	await hud.evaluate(() => window.electronAPI.switchToEditor()).catch(() => undefined);
	const editor = await windowOf(app, "editor");
	await editor.getByRole("button", { name: "Import Video File…" }).click();
	await expect(editor.locator("canvas").first()).toBeVisible();
	await editor.waitForTimeout(1500);
	await closeEditor();
	await expect.poll(() => isOpen(app, "editor")).toBe(false);
});

test("undo after loading a project doesn't bring back what was open before", async () => {
	const file = makeClip(home, "Videos/ClipKeep/clip.mp4");
	const project = path.join(home, "Videos", "plain.openscreen");
	await chooseFile(project);
	const editor = await openVideo(file);
	await pickMenu(app, "Save Project…");
	await expect.poll(() => fs.existsSync(project)).toBe(true);
	await editor.waitForTimeout(500);
	await addBlur(editor);
	await pickMenu(app, "Load Project…");
	await editor.getByRole("button", { name: "Discard & Load Project" }).click();
	await expect(editor.getByText("Blur 1")).toHaveCount(0);
	await editor.waitForTimeout(500);
	await editor.keyboard.press("Control+z");
	await editor.waitForTimeout(500);
	await expect(editor.getByText("Blur 1")).toHaveCount(0);
});

test("a finished export that couldn't be saved is asked about before closing", async () => {
	test.setTimeout(90_000);
	const editor = await openVideo(makeClip(home, "Videos/ClipKeep/clip.mp4", 1));
	// A folder with the file's name stands in for a place that can't be written.
	const blocked = path.join(home, "Videos", "blocked.mp4");
	fs.mkdirSync(blocked);
	await chooseFile(blocked);
	await startExport(editor);
	await expect(editor.getByRole("button", { name: "Choose Save Location" })).toBeAttached({
		timeout: 60_000,
	});
	await closeEditor();
	await expect(editor.getByText("You have unsaved changes.")).toBeVisible();

	const target = path.join(home, "Videos", "exported.mp4");
	await chooseFile(target);
	await clickAndClose(editor, "Save & Close");
	await expect.poll(() => isOpen(app, "editor")).toBe(false);
	const seconds = execFileSync("ffprobe", [
		...["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", target],
	]);
	expect(Math.abs(Number(seconds) - 1)).toBeLessThan(0.2);
	// Choosing another size was an edit, so there is a project as well.
	expect(fs.readdirSync(path.join(home, "Videos")).sort()).toEqual([
		"ClipKeep",
		"blocked.mp4",
		"exported.mp4",
		"exported.openscreen",
	]);
});

test("a damaged video says where, instead of exporting a frozen picture", async () => {
	test.setTimeout(90_000);
	const file = path.join(libraryIn(home), "damaged.mp4");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	execFileSync("ffmpeg", [
		...["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=3", "-c:v", "libx264"],
		...["-g", "10", "-pix_fmt", "yuv420p", "-movflags", "+faststart", file],
	]);
	const bytes = fs.readFileSync(file);
	bytes.fill(0xff, Math.floor(bytes.length * 0.35));
	fs.writeFileSync(file, bytes);
	const editor = await openVideo(file);
	const target = path.join(home, "Videos", "exported.mp4");
	await chooseFile(target);
	await startExport(editor);
	await expect(editor.getByText(/The video is damaged after \d\.\d seconds/).first()).toBeVisible({
		timeout: 60_000,
	});
	expect(fs.existsSync(target)).toBe(false);
});

test("44.1 kHz sound keeps its pitch and length at another speed", async () => {
	test.setTimeout(90_000);
	const editor = await openVideo(makeClip(home, "Videos/ClipKeep/beep.mp4", 1.5, 44_100));
	await editor.keyboard.press("s");
	await editor.waitForTimeout(400);
	const target = path.join(home, "Videos", "exported.mp4");
	await chooseFile(target);
	await startExport(editor);
	await expect.poll(() => fs.existsSync(target), { timeout: 60_000 }).toBe(true);
	await editor.waitForTimeout(500);
	const { streams } = JSON.parse(
		execFileSync("ffprobe", ["-v", "error", "-show_streams", "-of", "json", target]).toString(),
	) as { streams: { codec_type: string; duration: string }[] };
	const [video, sound] = ["video", "audio"].map((type) =>
		Number(streams.find((stream) => stream.codec_type === type)?.duration),
	);
	expect(Math.abs(video - sound), `${video}s of video, ${sound}s of sound`).toBeLessThan(0.25);
	// Count how often the 440 Hz beep crosses zero.
	const raw = execFileSync("ffmpeg", [
		...["-v", "error", "-i", target, "-ac", "1", "-ar", "48000", "-f", "s16le", "-"],
	]);
	const samples = new Int16Array(new Uint8Array(raw).buffer).slice(4800, 43_200);
	let crossings = 0;
	for (let i = 1; i < samples.length; i++) {
		if (samples[i - 1] < 0 !== samples[i] < 0) crossings++;
	}
	expect(Math.abs((crossings / 2 / samples.length) * 48_000 - 440)).toBeLessThan(15);
	// It starts with the picture, not a moment later.
	const start = new Int16Array(new Uint8Array(raw).buffer).findIndex((v) => Math.abs(v) > 500);
	expect(start / 48_000).toBeLessThan(0.06);
});

test("edits to an open screenshot land in the file after it is renamed", async () => {
	const file = makePicture(home, "shot.png");
	const renamed = path.join(libraryIn(home), "client.png");
	await hud.evaluate((target) => window.clipkeep.editItem(target), file);
	const editor = await windowOf(app, "annotate");
	await expect(editor.getByTestId("annotate-canvas")).toBeVisible();
	await hud.evaluate((target) => window.clipkeep.renameItem(target, "client"), file);
	await expect.poll(() => fs.existsSync(renamed)).toBe(true);
	const before = fs.readFileSync(renamed);
	await drag(editor, "tool-rect", 0.1, 0.4);
	await editor.keyboard.press("Control+s");
	await expect(editor.getByText("Saved and copied, ready to paste")).toBeVisible();
	expect(fs.existsSync(file)).toBe(false);
	expect(fs.readFileSync(renamed).equals(before)).toBe(false);

	// It can't follow a file that was renamed outside ClipKeep, so it says so.
	fs.renameSync(renamed, path.join(libraryIn(home), "elsewhere.png"));
	await drag(editor, "tool-rect", 0.5, 0.8);
	await editor.keyboard.press("Control+s");
	await expect(editor.getByText(/moved, renamed or deleted outside ClipKeep/)).toBeVisible();
});

test("saving an edited JPEG replaces it, so the version without blurs is gone", async () => {
	const file = makePicture(home, "photo.jpg");
	await hud.evaluate((target) => window.clipkeep.editItem(target), file);
	const editor = await windowOf(app, "annotate");
	await expect(editor.getByTestId("annotate-canvas")).toBeVisible();
	await drag(editor, "tool-crop", 0.25, 0.75);
	await editor.keyboard.press("Control+s");
	await expect(editor.getByText("Saved and copied, ready to paste")).toBeVisible();
	expect(fs.readdirSync(libraryIn(home))).toEqual(["photo.jpg"]);
	const [codec, width] = execFileSync("ffprobe", [
		...["-v", "error", "-show_entries", "stream=codec_name,width", "-of", "csv=p=0", file],
	])
		.toString()
		.trim()
		.split(",");
	expect(codec).toBe("mjpeg");
	expect(Math.abs(Number(width) - 200)).toBeLessThan(4);
});
