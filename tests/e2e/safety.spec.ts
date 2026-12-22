import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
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
		const said: string[] = [];
		(globalThis as { said?: string[] }).said = said;
		dialog.showMessageBox = (async (...args: unknown[]) => {
			said.push((args.at(-1) as { message: string }).message);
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
	const kept = ["unreadable-recording-1766400180000.webm"];
	await expect.poll(() => filesIn(work, ".webm")).toEqual(kept);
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

/** What the message boxes said, once `answerDialogs` stands in for them. */
const messages = () =>
	app.evaluate(() => (globalThis as { said?: string[] }).said ?? ([] as string[]));
const startArea = async () => {
	await hud.getByTestId("launch-record-area-button").click();
	const overlay = await windowOf(app, "area-overlay");
	await overlay.getByTestId("area-overlay").waitFor();
	await overlay.mouse.click(300, 300).catch(() => undefined);
};

test("a disk that fills up ends the recording, and keeps what there is", async () => {
	await start();
	await answerDialogs(0);
	await app.evaluate(() => {
		const { WriteStream } = process.getBuiltinModule("node:fs");
		const write = WriteStream.prototype._write;
		let chunks = 0;
		WriteStream.prototype._write = function (chunk, encoding, done) {
			if (String(this.path).endsWith(".log")) return write.call(this, chunk, encoding, done);
			if (++chunks > 3) return done(new Error("ENOSPC: no space left on device"));
			return write.call(this, chunk, encoding, done);
		};
	});
	await startArea();
	// Nobody presses stop.
	await expect.poll(() => filesIn(libraryIn(home), ".mp4").length, { timeout: 20_000 }).toBe(1);
	const [saved] = filesIn(libraryIn(home), ".mp4");
	const duration = execFileSync("ffprobe", [
		...["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0"],
		path.join(libraryIn(home), saved),
	]);
	expect(Number(duration)).toBeGreaterThan(1);
	await expect.poll(messages).toContain("The recording ended early");
	expect(await isRecording()).toBe(false);
});

test("a recording that can't be saved is kept, and saved at the next start", async () => {
	await start();
	await answerDialogs(0);
	const work = await app.evaluate(({ app: a }) => `${a.getPath("userData")}/recordings`);
	await startArea();
	await expect.poll(isRecording, { timeout: 15_000 }).toBe(true);
	await hud.waitForTimeout(2500);
	// The library folder can't be made: a file is in its place.
	fs.rmSync(libraryIn(home), { recursive: true, force: true });
	fs.mkdirSync(path.dirname(libraryIn(home)), { recursive: true });
	fs.writeFileSync(libraryIn(home), "");
	await app.evaluate(({ BrowserWindow }) => {
		for (const win of BrowserWindow.getAllWindows()) {
			if (win.webContents.getURL().includes("hud-overlay")) {
				win.webContents.send("stop-recording-from-tray");
			}
		}
	});
	await expect.poll(messages).toContain("The recording isn't in your library yet");
	expect(filesIn(work, ".webm").concat(filesIn(work, ".mp4"))).toHaveLength(1);
	await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined);

	fs.unlinkSync(libraryIn(home));
	await start();
	await expect.poll(() => filesIn(libraryIn(home), ".mp4").length).toBe(1);
});

test("quitting with unsaved edits asks once, then quits", async () => {
	const file = clip("Videos/ClipKeep/clip.mp4");
	await start();
	const makeEdit = async () => {
		const editor = await windowOf(app, "editor");
		await expect(editor.getByText("Loading video...")).not.toBeVisible({ timeout: 15_000 });
		await editor.waitForTimeout(1200);
		await editor.keyboard.press("b");
		await expect(editor.getByText("Blur 1")).toBeVisible();
		await editor.waitForTimeout(400);
		return editor;
	};
	const quit = () => app.evaluate(({ app: electronApp }) => electronApp.quit());
	const asked = (editor: Page) => editor.getByText("You have unsaved changes.");

	// A question left open when another recording takes over doesn't get in the way later.
	await hud.evaluate((target) => window.clipkeep.editItem(target), file);
	const first = await makeEdit();
	await quit();
	await expect(asked(first)).toBeVisible();
	await answerDialogs(1);
	const closed = first.waitForEvent("close");
	// Quitting has closed the other windows by now, so ask from the editor itself.
	await first
		.evaluate((target) => void window.clipkeep.editItem(target), file)
		.catch(() => undefined);
	await closed;

	const editor = await makeEdit();
	await quit();
	await expect(asked(editor)).toBeVisible();
	await editor.getByRole("button", { name: "Cancel" }).click();
	await editor.waitForTimeout(700);
	await expect(editor.getByText("Blur 1")).toBeVisible();

	const exited = new Promise((resolve) => app.process().once("exit", resolve));
	await quit();
	await editor
		.getByRole("button", { name: "Discard & Close" })
		.click()
		.catch((error: Error) => {
			if (!error.message.includes("has been closed")) throw error;
		});
	await exited;
});

test("undo while editing a text on a screenshot leaves one text", async () => {
	const file = path.join(libraryIn(home), "shot.png");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	execFileSync("ffmpeg", [
		...["-v", "error", "-f", "lavfi", "-i", "color=c=white:s=400x300", "-frames:v", "1", file],
	]);
	await start();
	await hud.evaluate((target) => window.clipkeep.editItem(target), file);
	const editor = await windowOf(app, "annotate");
	const canvas = editor.getByTestId("annotate-canvas");
	await expect(canvas).toBeVisible();
	const box = await canvas.boundingBox();
	if (!box) throw new Error("no canvas");
	const at: [number, number] = [box.x + 40, box.y + 40];
	await editor.getByTestId("tool-text").click();
	await editor.mouse.click(...at);
	await editor.keyboard.type("Hello");
	await editor.keyboard.press("Enter");
	await editor.getByTestId("tool-select").click();
	await editor.mouse.dblclick(at[0] + 15, at[1]);
	await editor.getByTestId("annotate-text-input").fill("Hello again");
	await editor.getByRole("button", { name: "Undo" }).click();
	await expect(editor.getByTestId("annotate-text-input")).toHaveCount(0);
	const { undo, redo } = {
		undo: editor.getByRole("button", { name: "Undo" }),
		redo: editor.getByRole("button", { name: "Redo" }),
	};
	await expect(redo).toBeEnabled();
	// One step back is the first text on its own, and one more is the empty picture.
	await undo.click();
	await expect(undo).toBeDisabled();
	await redo.click();
	await redo.click();
	await expect(redo).toBeDisabled();

	// Ctrl+S also works in the middle of typing.
	await editor.mouse.dblclick(at[0] + 15, at[1]);
	await editor.getByTestId("annotate-text-input").press("Control+s");
	await expect(editor.getByText("Saved and copied, ready to paste")).toBeVisible();
});

test("a shortcut pressed right after the extension's button wins", async () => {
	await start();
	const userData = await app.evaluate(({ app: a }) => a.getPath("userData"));
	const bridge = JSON.parse(fs.readFileSync(path.join(userData, "bridge.json"), "utf8"));
	await new Promise<void>((resolve) => {
		const socket = net.connect(bridge.address, () =>
			socket.write(`${JSON.stringify({ token: bridge.token, action: "recordScreen" })}\n`),
		);
		socket.on("data", () => undefined);
		socket.on("close", () => resolve());
	});
	void hud.evaluate(() => window.clipkeep.captureArea("record")).catch(() => undefined);
	await windowOf(app, "area-overlay");
	await hud.waitForTimeout(1500);
	expect(isOpen(app, "area-overlay")).toBe(true);
	expect(await isRecording()).toBe(false);
});
