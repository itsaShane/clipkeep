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

test("the camera goes off with the bar, but not in the middle of a recording", async () => {
	test.setTimeout(90_000);
	const showBar = (shown: boolean) =>
		app.evaluate(({ BrowserWindow }, show) => {
			const bar = BrowserWindow.getAllWindows().find((win) =>
				win.webContents.getURL().includes("windowType=hud-overlay"),
			);
			if (show) bar?.showInactive();
			else bar?.hide();
		}, shown);
	const state = () =>
		hud.evaluate(() => (window as unknown as { track: MediaStreamTrack }).track.readyState);
	const video = hud.getByTestId("webcam-picture").locator("video");
	const follow = async () => {
		await expect
			.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth > 0 && !v.paused))
			.toBe(true);
		await video.evaluate((v: HTMLVideoElement) => {
			const [track] = (v.srcObject as MediaStream).getTracks();
			(window as unknown as { track: MediaStreamTrack }).track = track;
		});
	};
	await hud.getByTestId("launch-webcam-button").click();
	await follow();
	await showBar(false);
	expect(await state()).toBe("live");
	await expect.poll(state, { timeout: 10_000 }).toBe("ended");
	await showBar(true);
	await follow();

	await record();
	await stopButton().waitFor();
	await showBar(false);
	await hud.waitForTimeout(7000);
	expect(await state()).toBe("live");
	await hud.evaluate(() =>
		document.querySelector<HTMLElement>('[data-testid="launch-record-button"]')?.click(),
	);
	const file = await saved();
	const sidecar = path.join(userData, "recordings", `${path.parse(file).name}.session.json`);
	await expect.poll(() => fs.existsSync(sidecar)).toBe(true);
	const { webcamVideoPath } = JSON.parse(fs.readFileSync(sidecar, "utf-8"));
	expect(frames(webcamVideoPath)).toBeGreaterThan(60);
	await expect.poll(state, { timeout: 15_000 }).toBe("ended");

	// Renamed in the file manager, the recording still has its webcam video. Deleted, it hasn't.
	const list = () =>
		hud.evaluate(() => window.clipkeep.listLibrary().then((items) => items.length));
	const renamed = path.join(path.dirname(file), "Another name.mp4");
	fs.renameSync(file, renamed);
	expect(await list()).toBe(1);
	await hud.waitForTimeout(3000);
	expect(fs.existsSync(webcamVideoPath)).toBe(true);
	fs.rmSync(renamed);
	expect(await list()).toBe(0);
	await expect.poll(() => fs.existsSync(webcamVideoPath), { timeout: 10_000 }).toBe(false);
	expect(fs.existsSync(sidecar)).toBe(false);
	expect(fs.existsSync(path.join(home, ".local", "share", "Trash"))).toBe(true);
});

test("a second webcam can be picked, also when the first is in use, and is used again", async () => {
	test.setTimeout(90_000);
	await endApp(app, home);
	home = makeHome();
	const twoWebcams = "--use-fake-device-for-media-stream=device-count=2";
	({ app, hud, userData } = await launchApp(home, twoWebcams));
	/** Another app has the first webcam. Also notes which ones are switched on. */
	const occupyFirst = () =>
		hud.evaluate(() => {
			const asked: string[] = [];
			(window as unknown as { asked: string[] }).asked = asked;
			const { mediaDevices } = navigator;
			const real = mediaDevices.getUserMedia.bind(mediaDevices);
			mediaDevices.getUserMedia = async (wanted) => {
				const cameras = (await mediaDevices.enumerateDevices()).filter(
					({ kind }) => kind === "videoinput",
				);
				const video = wanted?.video as { deviceId?: { exact: string } } | undefined;
				if (!video || "mandatory" in video) return real(wanted);
				const index = cameras.findIndex(({ deviceId }) => deviceId === video.deviceId?.exact);
				asked.push(String(index));
				if (index === 0) throw new DOMException("Device in use", "NotReadableError");
				return real(wanted);
			};
		});
	const asked = () => hud.evaluate(() => (window as unknown as { asked: string[] }).asked);
	const picture = hud.getByTestId("webcam-picture");
	const size = () =>
		picture.locator("video").evaluate((v: HTMLVideoElement) => [v.videoWidth, v.videoHeight]);

	await occupyFirst();
	await hud.getByTestId("launch-webcam-button").click();
	await expect(picture).toContainText("in use by another app");
	if (process.env.SHOTS) await hud.screenshot({ path: `${process.env.SHOTS}/webcam-busy.png` });
	await picture.getByRole("button", { name: "Try again" }).click();
	await expect.poll(asked).toEqual(["0", "0"]);
	await expect(picture).toContainText("in use by another app");

	// A recording goes on without it, and says so.
	await record();
	await stopButton().waitFor();
	await expect(picture).toContainText("It isn't being recorded");
	if (process.env.SHOTS)
		await hud.screenshot({ path: `${process.env.SHOTS}/webcam-busy-recording.png` });
	await hud.waitForTimeout(1000);
	await stopButton().click();
	expect(frames(await saved())).toBeGreaterThan(5);

	const list = hud.locator("select").last();
	await expect(list.locator("option")).toHaveCount(2);
	const second = await list.locator("option").nth(1).getAttribute("value");
	await list.selectOption(second);
	await expect.poll(size).toEqual([1280, 720]);
	await expect(picture).not.toContainText("in use");

	// After a restart it is the only one that is switched on.
	await hud.reload();
	await occupyFirst();
	await hud.getByTestId("launch-webcam-button").click();
	await expect.poll(size).toEqual([1280, 720]);
	expect(await asked()).toEqual(["1"]);

	// Unplugged in the middle of a recording, what it had is kept.
	await record();
	await stopButton().waitFor();
	await hud.waitForTimeout(1500);
	await picture.locator("video").evaluate((v: HTMLVideoElement) => {
		for (const track of (v.srcObject as MediaStream).getTracks()) {
			track.stop();
			track.dispatchEvent(new Event("ended"));
		}
	});
	await expect(picture).toContainText("This webcam was unplugged");
	await hud.waitForTimeout(1000);
	await stopButton().click();
	await saved(2);
	const sessions = () =>
		filesIn(path.join(userData, "recordings"), ".session.json").map((name) =>
			JSON.parse(fs.readFileSync(path.join(userData, "recordings", name), "utf-8")),
		);
	await expect.poll(() => sessions().filter((s) => s.webcamVideoPath).length).toBe(1);
	const kept = sessions().find((s) => s.webcamVideoPath);
	expect(frames(kept.webcamVideoPath)).toBeGreaterThan(15);
	// Back in, it is on again without a click.
	await expect(picture).toContainText("This webcam was unplugged");
	await hud.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event("devicechange")));
	await expect.poll(size).toEqual([1280, 720]);
	await expect(picture).not.toContainText("unplugged");
});
