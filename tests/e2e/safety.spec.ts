import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import {
	copiedSize,
	endApp,
	filesIn,
	isOpen,
	isPicking,
	launchApp,
	libraryIn,
	makeClip,
	makeHome,
	makePicture,
	pickMenu,
	windowOf,
} from "./launch";

/** Nothing a person made may be lost without them being asked. */
let home: string;
let app: ElectronApplication;
let hud: Page;

const start = async () => {
	({ app, hud } = await launchApp(home));
};
const clip = (name: string, seconds?: number) => makeClip(home, name, seconds);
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
	await endApp(app, home);
});

test("unsaved edits are asked about, however the editor is left", async () => {
	const file = clip("Videos/ClipKeep/clip.mp4");
	await start();
	await hud.evaluate((target) => window.clipkeep.editItem(target), file);
	const editor = await windowOf(app, "editor");
	await expect(editor.getByText("Loading video...")).not.toBeVisible({ timeout: 15_000 });
	await expect(async () => {
		await editor.keyboard.press("b");
		await expect(editor.getByText("Blur 1")).toBeVisible({ timeout: 2000 });
	}).toPass();
	await editor.waitForTimeout(400);

	// The library's shortcuts don't replace or close the editor.
	await hud.evaluate(() => window.clipkeep.openLibrary("captures"));
	const library = await windowOf(app, "library");
	await library.waitForTimeout(400);
	await pickMenu(app, "Save Project…");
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

	// Quitting asks as well, and calling that off leaves everything in place.
	await app.evaluate(({ app: electronApp }) => {
		setTimeout(() => electronApp.quit(), 50);
	});
	await expect(asked).toBeVisible();
	await editor.getByRole("button", { name: "Cancel" }).click();
	await expect(asked).not.toBeVisible();
	expect(isOpen(app, "hud-overlay")).toBe(true);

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
	await hud.evaluate(() => window.clipkeep.openLibrary("captures"));
	const library = await windowOf(app, "library");
	await library.evaluate(() => window.clipkeep.updateSettings({ countdownSeconds: 3 }));
	await library.close();
	await hud.getByTestId("launch-record-area-button").click();
	const overlay = await windowOf(app, "area-overlay");
	await overlay.getByTestId("area-overlay").waitFor();
	await overlay.mouse.click(300, 300).catch(() => undefined);
	await windowOf(app, "countdown-overlay");
	await hud.waitForTimeout(700);
	await hud.evaluate(() => window.clipkeep.captureArea("record"));
	await hud.waitForTimeout(4000);
	expect(await isPicking(app)).toBe(false);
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
	// Thrown away, but a virus scanner held on to the file.
	fs.writeFileSync(path.join(work, "recording-1766400240000.webm"), whole);
	fs.writeFileSync(path.join(work, "recording-1766400240000.webm.discarded"), "");
	const webcam = path.join(work, "recording-1766400000000-webcam.mp4");
	fs.copyFileSync(clip("webcam.mp4"), webcam);

	await start();
	const saved = () => fs.readdirSync(libraryIn(home)).filter((name) => /\.(mp4|webm)$/.test(name));
	await expect.poll(() => (fs.existsSync(libraryIn(home)) ? saved().length : 0)).toBe(2);
	expect(saved().filter((name) => name.endsWith(".mp4"))).toHaveLength(2);
	// What can't be read is kept rather than thrown away, but not passed off as a recording.
	const kept = ["unreadable-recording-1766400180000.webm"];
	await expect.poll(() => filesIn(work, ".webm")).toEqual(kept);
	expect(filesIn(work, ".discarded")).toEqual([]);
	const items = await hud.evaluate(() => window.clipkeep.listLibrary());
	expect(items.filter((item) => item.hasWebcam)).toHaveLength(1);
	await windowOf(app, "saved-popup");
});

test("saving an edited screenshot crops it and replaces the copied picture", async () => {
	const file = makePicture(home, "shot.png");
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

	const size = await copiedSize(app);
	expect(Math.abs(size.width - 200)).toBeLessThan(4);
	expect(Math.abs(size.height - 150)).toBeLessThan(4);
	const saved = execFileSync("ffprobe", [
		...["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", file],
	]).toString();
	expect(saved.trim()).toBe(`${size.width},${size.height}`);

	// Quitting asks about a new change. Calling that off leaves the bar there as well.
	await editor.getByTestId("tool-crop").click();
	const again = await box();
	await editor.mouse.move(again.x + again.width * 0.2, again.y + again.height * 0.2);
	await editor.mouse.down();
	await editor.mouse.move(again.x + again.width * 0.8, again.y + again.height * 0.8, { steps: 3 });
	await editor.mouse.up();
	await editor.waitForTimeout(300);
	await app.evaluate(({ app: electronApp, dialog }) => {
		dialog.showMessageBoxSync = () => 0;
		setTimeout(() => electronApp.quit(), 50);
	});
	await editor.waitForTimeout(1500);
	expect(isOpen(app, "annotate")).toBe(true);
	expect(isOpen(app, "hud-overlay")).toBe(true);
	await editor.keyboard.press("Control+s");
	await editor.waitForTimeout(700);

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
	await hud.evaluate(() => window.clipkeep.openLibrary("captures"));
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

/** Have the app think it's on Windows, where a program of its own does the recording. */
const recordWith = async (script: string) => {
	const helper = path.join(home, "helper.sh");
	const video = clip("helper.mp4", 3);
	fs.writeFileSync(
		helper,
		`#!/bin/sh\nout=$(printf '%s' "$1" | grep -o '[^"]*recording-[0-9]*\\.mp4' | head -n 1)\necho "Recording started"\nsave() { cp '${video}' "$out"; }\n${script}\n`,
		{ mode: 0o755 },
	);
	await app.evaluate((_electron, file) => {
		process.env.OPENSCREEN_WGC_CAPTURE_EXE = file;
		process.getSystemVersion = () => "10.0.26300";
		Object.defineProperty(process, "platform", { value: "win32" });
	}, helper);
	await hud.reload();
	await hud.getByTestId("launch-record-area-button").waitFor();
};
const ENDS_BY_ITSELF = "sleep 3; save; echo 'ERROR: Failed to encode WGC frame' >&2; exit 1";

test("a recording program that quits halfway doesn't go unnoticed", async () => {
	await start();
	await recordWith(ENDS_BY_ITSELF);
	await answerDialogs(0);
	await startArea();
	await expect.poll(isRecording, { timeout: 15_000 }).toBe(true);
	// Nobody presses stop.
	await expect.poll(() => filesIn(libraryIn(home), ".mp4").length, { timeout: 15_000 }).toBe(1);
	await expect.poll(messages).toContain("The recording ended early");
	expect(await isRecording()).toBe(false);
});

test("an original that can't be deleted yet doesn't make a saved recording look lost", async () => {
	await start();
	await recordWith(ENDS_BY_ITSELF);
	await answerDialogs(0);
	const work = await app.evaluate(({ app: a }) => {
		const files = process.getBuiltinModule("node:fs/promises");
		const { rename, rm, unlink } = files;
		// The library is on another drive, and a virus scanner holds on to the original.
		const isOriginal = (file: unknown) => /recording-\d+\.mp4$/.test(String(file));
		const refuse = (code: string) => Promise.reject(Object.assign(new Error(code), { code }));
		files.rename = (from, to) => (isOriginal(from) ? refuse("EXDEV") : rename(from, to));
		files.rm = (file, options) => (isOriginal(file) ? refuse("EBUSY") : rm(file, options));
		files.unlink = (file) => (isOriginal(file) ? refuse("EBUSY") : unlink(file));
		return `${a.getPath("userData")}/recordings`;
	});
	await startArea();
	await expect.poll(messages, { timeout: 20_000 }).toEqual(["The recording ended early"]);
	expect(filesIn(libraryIn(home), ".mp4")).toHaveLength(1);
	expect(filesIn(work, ".discarded")).toHaveLength(1);
	await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined);

	// It isn't taken for a second recording at the next start.
	await start();
	await expect
		.poll(() => fs.readdirSync(work).filter((name) => /^recording-/.test(name)))
		.toEqual([]);
	expect(filesIn(libraryIn(home), ".mp4")).toHaveLength(1);
});

const crashRecorder = () =>
	app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()
			.find((win) => win.webContents.getURL().includes("hud-overlay"))
			?.webContents.forcefullyCrashRenderer(),
	);
for (const [what, script] of [
	["the browser's recorder", null],
	["a program of its own", 'read stop; save; echo "Recording stopped. Output path: $out"'],
] as const) {
	test(`a recorder bar that crashes is replaced, and its recording saved (${what})`, async () => {
		await start();
		if (script) await recordWith(script);
		await answerDialogs(0);
		await startArea();
		await expect.poll(isRecording, { timeout: 15_000 }).toBe(true);
		await hud.waitForTimeout(5000);
		await crashRecorder();
		await expect.poll(() => filesIn(libraryIn(home), ".mp4").length, { timeout: 15_000 }).toBe(1);
		await expect.poll(messages).toEqual(["The recorder bar stopped working"]);

		// The new one works.
		await expect.poll(isRecording, { timeout: 15_000 }).toBe(false);
		hud = await windowOf(app, "hud-overlay");
		await startArea();
		await expect.poll(isRecording, { timeout: 15_000 }).toBe(true);
	});
}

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
	const file = makePicture(home, "shot.png", "white");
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

	// The same goes for the keyboard, once the text no longer has it.
	await editor.mouse.dblclick(at[0] + 15, at[1]);
	const input = editor.getByTestId("annotate-text-input");
	await input.fill("Hello once more");
	await input.evaluate((element) => element.blur());
	await editor.keyboard.press("Control+z");
	await expect(input).toHaveCount(0);
	await expect(redo).toBeEnabled();
	await editor.keyboard.press("Control+y");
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
	await expect.poll(() => isPicking(app)).toBe(true);
	await hud.waitForTimeout(1500);
	expect(await isPicking(app)).toBe(true);
	expect(await isRecording()).toBe(false);
});
