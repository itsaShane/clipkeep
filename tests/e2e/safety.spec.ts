import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { filesIn, isOpen, launchApp, libraryIn, makeHome, windowOf } from "./launch";

/** Nothing a person made may be lost without them being asked. */
let home: string;
let app: ElectronApplication;
let hud: Page;

const start = async () => {
	({ app, hud } = await launchApp(home));
};
const clip = (name: string, seconds = 2) => {
	const file = path.join(home, name);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const codec = name.endsWith(".webm") ? ["-c:v", "libvpx", "-g", "15"] : ["-c:v", "libx264"];
	execFileSync("ffmpeg", [
		...["-v", "error", "-f", "lavfi", "-i", `color=c=0x1040a0:s=320x180:r=30:d=${seconds}`],
		...[...codec, "-pix_fmt", "yuv420p", file],
	]);
	return file;
};
const pickMenu = (label: string) =>
	app.evaluate(({ Menu }, text) => {
		const file = Menu.getApplicationMenu()?.items.find((item) => item.label === "File");
		file?.submenu?.items.find((item) => item.label.startsWith(text))?.click();
	}, label);
const answerDialogs = (response: number) =>
	app.evaluate(({ dialog }, answer) => {
		const shown = { count: 0 };
		(globalThis as { shown?: typeof shown }).shown = shown;
		dialog.showMessageBox = (async () => {
			shown.count++;
			return { response: answer, checkboxChecked: false };
		}) as typeof dialog.showMessageBox;
	}, response);
const isRecording = () =>
	app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()
			.find((win) => win.webContents.getURL().includes("hud-overlay"))
			?.webContents.executeJavaScript(
				"Boolean([...document.querySelectorAll('button')].find((b) => /\\d+:\\d\\d/.test(b.textContent)))",
			),
	);

test.beforeEach(() => {
	home = makeHome();
});
test.afterEach(async () => {
	await app?.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined);
	fs.rmSync(home, { recursive: true, force: true });
});

test("unsaved edits are asked about, however the editor is left", async () => {
	const file = clip("Videos/ClipKeep/clip.mp4");
	await start();
	await hud.evaluate((target) => window.clipkeep.editItem(target), file);
	const editor = await windowOf(app, "editor");
	await expect(editor.getByText("Loading video...")).not.toBeVisible({ timeout: 15_000 });
	await editor.waitForTimeout(1200);
	await editor.keyboard.press("b");
	await expect(editor.getByText("Blur 1")).toBeVisible();
	await editor.waitForTimeout(400);

	// The library's shortcuts don't replace or close the editor.
	await hud.evaluate(() => window.clipkeep.openLibrary());
	const library = await windowOf(app, "library");
	await library.waitForTimeout(400);
	await pickMenu("Save Project…");
	await editor.waitForTimeout(300);
	await expect(editor.getByText("Blur 1")).toBeVisible();

	// Return to the recorder: asked, then kept.
	await editor.getByRole("button", { name: "Return to Recorder" }).click();
	const asked = editor.getByText("You have unsaved changes.");
	await expect(asked).toBeVisible();
	// Closing again is not an answer.
	const closeEditor = () =>
		app.evaluate(({ BrowserWindow }) =>
			BrowserWindow.getAllWindows()
				.find((win) => win.webContents.getURL().includes("windowType=editor"))
				?.close(),
		);
	await closeEditor();
	await closeEditor();
	await editor.waitForTimeout(500);
	await expect(asked).toBeVisible();
	await editor.getByRole("button", { name: "Cancel" }).click();
	await expect(asked).not.toBeVisible();
	await expect(editor.getByText("Blur 1")).toBeVisible();

	await editor.getByRole("button", { name: "Return to Recorder" }).click();
	await editor
		.getByRole("button", { name: "Discard & Close" })
		.click()
		.catch((error: Error) => {
			if (!error.message.includes("has been closed")) throw error;
		});
	await expect.poll(() => isOpen(app, "editor")).toBe(false);
	await expect
		.poll(() =>
			app.evaluate(({ BrowserWindow }) =>
				BrowserWindow.getAllWindows()
					.find((win) => win.webContents.getURL().includes("hud-overlay"))
					?.isVisible(),
			),
		)
		.toBe(true);
});

test("asking again during the countdown calls the recording off", async () => {
	await start();
	await hud.evaluate(() => window.clipkeep.updateSettings({ countdownSeconds: 3 }));
	await hud.getByTestId("launch-record-area-button").click();
	const overlay = await windowOf(app, "area-overlay");
	await overlay.getByTestId("area-overlay").waitFor();
	await overlay.mouse.click(300, 300).catch(() => undefined);
	await windowOf(app, "countdown-overlay");
	await hud.waitForTimeout(700);
	await hud.evaluate(() => window.clipkeep.captureArea("record"));
	await hud.waitForTimeout(4000);
	expect(isOpen(app, "area-overlay")).toBe(false);
	expect(await isRecording()).toBe(false);
	expect(filesIn(libraryIn(home), ".mp4")).toEqual([]);
});

test("quitting while recording saves it first", async () => {
	await start();
	await answerDialogs(1);
	await hud.getByTestId("launch-record-area-button").click();
	const overlay = await windowOf(app, "area-overlay");
	await overlay.getByTestId("area-overlay").waitFor();
	await overlay.mouse.click(300, 300).catch(() => undefined);
	await expect.poll(isRecording, { timeout: 15_000 }).toBe(true);
	await hud.waitForTimeout(2500);
	const exited = new Promise((resolve) => app.process().once("exit", resolve));
	await app.evaluate(({ app: electronApp }) => electronApp.quit()).catch(() => undefined);
	await exited;
	const [saved] = filesIn(libraryIn(home), ".mp4");
	const duration = execFileSync("ffprobe", [
		...["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0"],
		path.join(libraryIn(home), saved),
	]);
	expect(Number(duration)).toBeGreaterThan(1.5);
});

test("a recording cut off by a crash is saved at the next start", async () => {
	await start();
	const work = await app.evaluate(({ app: a }) => `${a.getPath("userData")}/recordings`);
	await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined);
	const whole = fs.readFileSync(clip("whole.webm", 4));
	fs.mkdirSync(work, { recursive: true });
	fs.writeFileSync(path.join(work, "recording-1766400000000.webm"), whole);
	fs.writeFileSync(
		path.join(work, "recording-1766400060000.webm"),
		whole.subarray(0, Math.floor(whole.length * 0.7)),
	);
	fs.writeFileSync(path.join(work, "recording-1766400120000.webm"), "");
	fs.writeFileSync(path.join(work, "recording-1766400180000.webm"), "not a video at all");

	await start();
	const saved = () => fs.readdirSync(libraryIn(home)).filter((name) => /\.(mp4|webm)$/.test(name));
	await expect.poll(() => (fs.existsSync(libraryIn(home)) ? saved().length : 0)).toBe(2);
	expect(saved().filter((name) => name.endsWith(".mp4"))).toHaveLength(2);
	// What can't be read is kept rather than thrown away, but not passed off as a recording.
	await expect.poll(() => filesIn(work, ".webm")).toEqual(["recording-1766400180000.webm"]);
	await windowOf(app, "saved-popup");
});

test("saving an edited screenshot crops it and replaces the copied picture", async () => {
	const file = path.join(libraryIn(home), "shot.png");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	execFileSync("ffmpeg", [
		...["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=400x300", "-frames:v", "1", file],
	]);
	await start();
	await app.evaluate(({ clipboard }) => clipboard.writeText("before"));
	await hud.evaluate((target) => window.clipkeep.editItem(target), file);
	const editor = await windowOf(app, "annotate");
	const canvas = editor.getByTestId("annotate-canvas");
	await expect(canvas).toBeVisible();
	const box = async () => {
		const bounds = await canvas.boundingBox();
		if (!bounds) throw new Error("no canvas");
		return bounds;
	};

	await editor.getByTestId("tool-crop").click();
	const { x, y, width, height } = await box();
	await editor.mouse.move(x + width * 0.25, y + height * 0.25);
	await editor.mouse.down();
	await editor.mouse.move(x + width * 0.6, y + height * 0.6);
	await editor.mouse.move(x + width * 0.75, y + height * 0.75);
	await editor.mouse.up();
	// Not applied yet, but it is what the person sees.
	await editor.keyboard.press("Control+s");
	await expect(editor.getByText("Saved and copied, ready to paste")).toBeVisible();

	const size = await app.evaluate(({ clipboard }) => clipboard.readImage().getSize());
	expect(Math.abs(size.width - 200)).toBeLessThan(4);
	expect(Math.abs(size.height - 150)).toBeLessThan(4);
	const saved = execFileSync("ffprobe", [
		...["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", file],
	]).toString();
	expect(saved.trim()).toBe(`${size.width},${size.height}`);

	// Everything is saved, so closing asks nothing.
	await app.evaluate(({ dialog }) => {
		dialog.showMessageBoxSync = () => 0;
	});
	await editor.waitForTimeout(200);
	await app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()
			.find((win) => win.webContents.getURL().includes("windowType=annotate"))
			?.close(),
	);
	await expect.poll(() => isOpen(app, "annotate")).toBe(false);
});

test("hotkeys rest while a new one is being chosen", async () => {
	await start();
	await hud.evaluate(() => window.clipkeep.openLibrary());
	const library = await windowOf(app, "library");
	await library.getByTestId("library-settings-tab").click();
	const isOn = () =>
		app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered("CommandOrControl+Alt+5"));
	expect(await isOn()).toBe(true);
	await library.getByRole("button", { name: /Alt.*5/ }).click();
	await expect.poll(isOn).toBe(false);
	await library.getByRole("button", { name: "Press keys…" }).click();
	await expect.poll(isOn).toBe(true);
});
