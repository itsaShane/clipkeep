import fs from "node:fs";
import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import {
	endApp,
	filesIn,
	launchApp,
	libraryIn,
	makeClip,
	makeHome,
	makePicture,
	windowOf,
} from "./launch";

/** The problem log says how long things take and how much memory they need, but not what is in them. */
let home: string;
let app: ElectronApplication;
let hud: Page;
let logFile: string;

const readLog = () => fs.readFileSync(logFile, "utf8");
const logged = (text: RegExp, timeout = 10_000) => expect.poll(readLog, { timeout }).toMatch(text);

test.beforeEach(async () => {
	home = makeHome();
	const video = makeClip(home, "Videos/ClipKeep/secret plans.mp4", 1);
	makePicture(home, "shot.png");
	let userData: string;
	({ app, hud, userData } = await launchApp(home));
	logFile = path.join(userData, "logs/clipkeep.log");
	await app.evaluate(
		({ dialog }, target) => {
			dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
		},
		path.join(home, "out.mp4"),
	);
	expect(fs.existsSync(video)).toBe(true);
});
test.afterEach(async () => {
	if (process.env.SHOTS) {
		const name = `log-${test.info().title.replace(/\W+/g, "-")}.txt`;
		fs.copyFileSync(logFile, path.join(process.env.SHOTS, name));
	}
	await endApp(app, home);
});

const chooseArea = async () => {
	const overlay = await windowOf(app, "area-overlay");
	await overlay.getByTestId("area-overlay").waitFor();
	await overlay.mouse.click(300, 300).catch(() => undefined);
};

test("captures are timed from the click to the saved file", async () => {
	await logged(/INFO {2}\[app\] Ready \d+ ms after launch/);
	await logged(/\[hud-overlay\] First picture \d+ ms after opening, \d+ ms after launch/);
	await logged(/\[app\] The library's drive: [\d.]+ GB free/);
	await logged(/\[settings\] In use: \{"hotkeys"/);

	await hud.evaluate(() => window.clipkeep.openLibrary());
	await logged(/\[library\] Showing a list of 2 captures \d+ ms after opening/);
	void hud.evaluate(() => window.clipkeep.captureArea("screenshot")).catch(() => undefined);
	await chooseArea();
	await logged(/Area selector shown after \d+ ms/);
	await logged(/Area chosen \(whole screen\) after \d+ ms/);
	await logged(
		/Screenshot saved in \d+ ms: \d+ making the file, \d+ writing it, \d+x\d+, [\d.]+ [KM]B/,
	);
	await logged(/DEBUG \[request\] clipkeep:list-library took \d+ ms/);

	void hud.evaluate(() => window.clipkeep.captureArea("record")).catch(() => undefined);
	await chooseArea();
	await logged(/Going to record screen: computer sound \w+, microphone \w+, webcam \w+/);
	await logged(/Recording started after \d{1,5} ms, with a countdown of 0 s/, 15_000);
	await logged(/Memory at the start of a recording: \d+ MB in \d+ processes \(.*main \d+/);
	await hud.waitForTimeout(1500);
	await app.evaluate(({ BrowserWindow }) => {
		for (const win of BrowserWindow.getAllWindows()) {
			if (win.webContents.getURL().includes("hud-overlay")) {
				win.webContents.send("stop-recording-from-tray");
			}
		}
	});
	await logged(/Recording stopped after [\d.]+ s/);
	await logged(/Memory at the end of a recording/);
	await logged(/Recording saved \d+ ms after it stopped, \d+ of them .* as \.mp4, [\d.]+ [KM]B/);
	await expect.poll(() => filesIn(libraryIn(home), ".mp4").length).toBe(2);
	await logged(/Memory after starting: .*hud-overlay \d+/, 15_000);
	await logged(/Graphics: drawing \w+/);
	expect(readLog()).not.toContain("secret plans");
	expect(readLog()).not.toContain("base64");
});

test("an export is timed, with the memory before and after", async () => {
	const video = path.join(libraryIn(home), "secret plans.mp4");
	await hud.evaluate((target) => window.clipkeep.editItem(target), video);
	const editor = await windowOf(app, "editor");
	await expect(editor.getByText("Loading video...")).not.toBeVisible({ timeout: 15_000 });
	await editor.waitForTimeout(1000);
	await logged(/\[editor\] Showing a video of 1\.0 s \d+ ms after opening/);
	await editor.getByTestId("testId-export-panel-button").click();
	await editor.getByTestId("testId-export-button").click();
	await logged(
		/Export started: mp4 of \d+x\d+ at 60 pictures a second, from 1\.0 s of 320x180 video, with 0 zooms/,
	);
	await logged(/Memory before an export/);
	await logged(/Export finished after [\d.]+ s: [\d.]+ MB/, 90_000);
	await logged(/Memory after an export/);
});
