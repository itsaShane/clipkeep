import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { endApp, filesIn, isPicking, launchApp, libraryIn, makeHome, windowOf } from "./launch";

/** Recording with a pretend webcam, and starts and stops that don't go as they should. */
let app: ElectronApplication;
let hud: Page;
let home: string;
let userData: string;

test.beforeEach(async () => {
	home = makeHome();
	({ app, hud, userData } = await launchApp(home, "--use-fake-device-for-media-stream"));
});
test.afterEach(() => endApp(app, home));

/** Clicking without dragging takes the whole screen. */
const record = async () => {
	void hud.evaluate(() => window.clipkeep.captureArea("record")).catch(() => undefined);
	await expect.poll(() => isPicking(app)).toBe(true);
	const overlay = await windowOf(app, "area-overlay");
	await overlay.getByTestId("area-overlay").waitFor();
	await overlay.mouse.click(300, 300).catch(() => undefined);
};
const stopButton = () => hud.getByTestId("launch-record-button").filter({ hasText: ":" });
const saved = async (count = 1) => {
	await expect.poll(() => filesIn(libraryIn(home), ".mp4").length, { timeout: 30_000 }).toBe(count);
	return path.join(libraryIn(home), filesIn(libraryIn(home), ".mp4")[0]);
};
const frames = (file: string) =>
	Number(
		execFileSync("ffprobe", [
			..."-v error -count_frames -select_streams v:0 -show_entries stream=nb_read_frames".split(
				" ",
			),
			..."-of csv=p=0".split(" "),
			file,
		])
			.toString()
			.trim()
			.replace(",", ""),
	);

test("the webcam is shown before and while recording, and can be hidden without losing it", async () => {
	const picture = hud.getByTestId("webcam-picture");
	await expect(picture).toHaveCount(0);
	await hud.getByTestId("launch-webcam-button").click();
	const video = picture.locator("video");
	await expect
		.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth > 0 && v.currentTime > 0))
		.toBe(true);
	if (process.env.SHOTS) await hud.screenshot({ path: `${process.env.SHOTS}/webcam-before.png` });
	const isWhole = () =>
		picture.evaluate((element) => {
			const { left, top, right } = element.getBoundingClientRect();
			return left >= 0 && top >= 0 && right <= window.innerWidth;
		});
	await expect.poll(isWhole).toBe(true);

	await record();
	await stopButton().waitFor();
	await expect(video).toBeVisible();
	await expect.poll(isWhole).toBe(true);
	if (process.env.SHOTS) await hud.screenshot({ path: `${process.env.SHOTS}/webcam-during.png` });
	await picture.getByRole("button", { name: "Hide the webcam picture" }).click();
	await expect(picture).toHaveCount(0);
	await hud.getByTestId("launch-show-webcam-button").click();
	await expect(picture).toBeVisible();
	await picture.getByRole("button", { name: "Hide the webcam picture" }).click();
	await hud.waitForTimeout(1500);
	await stopButton().click();

	const file = await saved();
	expect(frames(file)).toBeGreaterThan(5);
	const sidecar = path.join(userData, "recordings", `${path.parse(file).name}.session.json`);
	await expect.poll(() => fs.existsSync(sidecar)).toBe(true);
	const session = JSON.parse(fs.readFileSync(sidecar, "utf-8"));
	expect(frames(session.webcamVideoPath)).toBeGreaterThan(5);

	// The choice is only about recording, and it is remembered.
	await expect(picture).toBeVisible();
	await expect(picture.getByRole("checkbox")).not.toBeChecked();
	await hud.reload();
	await hud.getByTestId("launch-webcam-button").click();
	await expect(picture.getByRole("checkbox")).not.toBeChecked();
	await hud.getByTestId("launch-webcam-button").click();
	await expect(picture).toHaveCount(0);

	// In the editor: no zooms by itself, and the webcam can be left out and brought back.
	const popup = await windowOf(app, "saved-popup");
	await popup.getByRole("button", { name: /edit/i }).first().click();
	const editor = await windowOf(app, "editor");
	const webcam = editor.locator('video[src*="webcam"]');
	await expect(webcam).toHaveCount(1, { timeout: 20_000 });
	await expect(editor.locator('[title^="Auto zoom suggestions off"]')).toBeVisible();
	const shown = editor.getByRole("switch", { name: "Show webcam" });
	if (!(await shown.isVisible()))
		await editor
			.getByRole("button", { name: /layout/i })
			.first()
			.click();
	await expect(shown).toBeChecked();
	if (process.env.SHOTS)
		await editor.screenshot({ path: `${process.env.SHOTS}/webcam-editor.png` });
	await shown.click();
	await expect(webcam).not.toBeVisible();
	if (process.env.SHOTS)
		await editor.screenshot({ path: `${process.env.SHOTS}/webcam-left-out.png` });
	await shown.click();
	await expect(webcam).toBeVisible();
});

test("a recording that is stopped right away still has something in it", async () => {
	// Before the encoder had any time, which a slow one also takes when a person clicks.
	await hud.evaluate(() => {
		const Recorder = window.MediaRecorder;
		window.MediaRecorder = class extends Recorder {
			start(every?: number) {
				super.start(every);
				const stop = () => {
					const button = document.querySelector<HTMLElement>(
						'[data-testid="launch-record-button"]',
					);
					if (button?.innerText.includes(":")) button.click();
					else setTimeout(stop);
				};
				stop();
			}
		};
	});
	await record();
	expect(frames(await saved())).toBeGreaterThan(0);
});

/** The app's own native recorder is only on Windows, so this stands in for one that fails. */
const pretendWindows = (result: object) =>
	app.evaluate(({ ipcMain }, answer) => {
		const answers: Record<string, unknown> = {
			"get-platform": "win32",
			"is-native-windows-capture-available": { success: true, available: true },
			"start-native-windows-recording": answer,
		};
		for (const [channel, value] of Object.entries(answers)) {
			ipcMain.removeHandler(channel);
			ipcMain.handle(channel, () => value);
		}
	}, result);

test("records in another way when Windows refuses to encode", async () => {
	await pretendWindows({ success: false, error: "SetInputMediaType failed" });
	await record();
	await stopButton().waitFor();
	await hud.waitForTimeout(1200);
	await stopButton().click();
	expect(frames(await saved())).toBeGreaterThan(5);
});

test("says so when a minimised window can't be opened", async () => {
	await app.evaluate(({ dialog }) => {
		const boxes: string[] = [];
		(globalThis as unknown as { boxes: string[] }).boxes = boxes;
		dialog.showMessageBox = (async (options: Electron.MessageBoxOptions) => {
			boxes.push(options.message);
			return { response: 0, checkboxChecked: false };
		}) as unknown as typeof dialog.showMessageBox;
	});
	await pretendWindows({ success: false, isMinimised: true });
	await record();
	await expect
		.poll(() => app.evaluate(() => (globalThis as unknown as { boxes: string[] }).boxes))
		.toEqual(["That window is minimised"]);
	await expect(stopButton()).toHaveCount(0);
	// The next one can start.
	await pretendWindows({ success: false, error: "no" });
	await record();
	await stopButton().waitFor();
});

test("a window with an odd size is recorded, and not in black", async () => {
	const id = await app.evaluate(async ({ BrowserWindow }) => {
		const win = new BrowserWindow({ width: 601, height: 401, frame: false, title: "Odd one" });
		await win.loadURL("data:text/html,<title>Odd one</title><body style='background:red'>");
		return win.getMediaSourceId();
	});
	await hud.evaluate(
		(id) => window.electronAPI.selectSource({ id, name: "Odd one", display_id: "" } as never),
		id,
	);
	await hud.getByTestId("launch-record-button").click();
	await stopButton().waitFor();
	await hud.waitForTimeout(1500);
	await stopButton().click();
	const file = await saved();
	const [width, height] = execFileSync("ffprobe", [
		..."-v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0".split(" "),
		file,
	])
		.toString()
		.trim()
		.split(",")
		.map(Number);
	const pixel = execFileSync("ffmpeg", [
		..."-v error -i".split(" "),
		file,
		..."-frames:v 1 -vf scale=1:1 -f rawvideo -pix_fmt rgb24 -".split(" "),
	]);
	expect([width, height]).toEqual([600, 400]);
	expect(pixel[0]).toBeGreaterThan(200);
});
