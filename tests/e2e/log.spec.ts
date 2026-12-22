import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type ElectronApplication, _electron as electron, expect, test } from "@playwright/test";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const home = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "clipkeep-log-")), "mary.byrne");
let logFile = "";

async function start(): Promise<ElectronApplication> {
	const app = await electron.launch({
		args: [path.join(ROOT, "dist-electron/main.js"), "--no-sandbox"],
		env: {
			...(process.env as Record<string, string>),
			HOME: home,
			XDG_CONFIG_HOME: path.join(home, "config"),
			HEADLESS: "true",
		},
	});
	const hud = await app.firstWindow();
	await hud.waitForLoadState("load");
	logFile = path.join(
		await app.evaluate(({ app: a }) => a.getPath("userData")),
		"logs/clipkeep.log",
	);
	return app;
}

const readLog = () => fs.readFileSync(logFile, "utf8");
const logged = (text: string | RegExp) => expect.poll(readLog, { timeout: 10_000 }).toMatch(text);
const badExits = () => readLog().split("did not close normally").length - 1;

test.describe.configure({ mode: "serial" });
test.beforeAll(() => fs.mkdirSync(home, { recursive: true }));

test("records errors, failed requests and crashes, and closes cleanly", async () => {
	const app = await start();
	const hud = await app.firstWindow();
	await logged(/Started ClipKeep .* memory/);
	await logged(/Displays: \d+x\d+/);

	await hud.evaluate((folder) => {
		console.error("forced report", new Error("forced reported error"), { width: 5 });
		setTimeout(() => {
			throw new Error(`forced window error in ${folder}/Videos/x.mp4`);
		});
		void Promise.reject(new Error("forced window rejection"));
		for (let i = 0; i < 50; i++) console.warn("forced repeat");
	}, home);
	await logged(/ERROR \[hud-overlay\] .*forced reported error\n {4,}at /);
	await logged(
		/ERROR \[hud-overlay\] .*Uncaught error: Error: forced window error in ~\/Videos\/x\.mp4\n {4,}at /,
	);
	await logged(/ERROR \[hud-overlay\] .*forced window rejection\n {4,}at /);
	expect(readLog().split("forced repeat").length - 1).toBe(1);

	await app.evaluate(({ dialog }) => {
		dialog.showErrorBox = () => undefined;
		setTimeout(() => {
			throw new Error("forced main error");
		});
		void Promise.reject(new Error("forced main rejection"));
	});
	await logged(/Uncaught error: Error: forced main error\n {4,}at /);
	await logged("Unhandled rejection: Error: forced main rejection");
	await logged("The line above came 49 more time(s)");

	await hud.evaluate(() => window.clipkeep.openItem("/etc/hostname"));
	await logged("clipkeep:open-item failed: Not a ClipKeep file");

	await hud.evaluate(() => window.clipkeep.openLibrary());
	await expect
		.poll(() => app.windows().some((page) => page.url().includes("windowType=library")))
		.toBe(true);
	const library = app.windows().find((page) => page.url().includes("windowType=library"));
	if (!library) throw new Error("no library window");
	await library.getByRole("button", { name: "Settings" }).click();

	const copy = path.join(home, "copy.txt");
	await app.evaluate(({ dialog, shell }, filePath) => {
		dialog.showSaveDialog = async () => ({ canceled: false, filePath });
		shell.openPath = async (opened) => {
			console.info("asked to open", opened);
			return "";
		};
	}, copy);
	await library.getByRole("button", { name: "Save a copy" }).click();
	await expect(library.getByText(/^Saved to .*copy\.txt$/)).toBeVisible();
	expect(fs.readFileSync(copy, "utf8")).toContain("forced main error");
	if (process.env.SHOTS) {
		await library.screenshot({ path: path.join(process.env.SHOTS, "log-settings.png") });
	}
	await library.getByRole("button", { name: "Open", exact: true }).click();
	await logged(/asked to open .*clipkeep\.log/);

	await app.evaluate(({ BrowserWindow }) => {
		BrowserWindow.getAllWindows()
			.find((win) => win.webContents.getURL().includes("windowType=library"))
			?.webContents.forcefullyCrashRenderer();
	});
	await logged(/ERROR \[library\] This window crashed: /);

	await app.close();
	await logged("Closed normally");
	expect(readLog()).not.toContain("mary.byrne");
});

test("the next start says when the last run ended badly, and only then", async () => {
	const crashed = await start();
	expect(badExits()).toBe(0);
	const gone = new Promise((resolve) => crashed.process().once("exit", resolve));
	await crashed.evaluate(() => setTimeout(() => process.crash(), 50));
	await gone;

	const afterCrash = await start();
	expect(badExits()).toBe(1);
	expect(readLog()).toMatch(/Crash file from that run: .*\.dmp/);
	await afterCrash.close();

	const afterClose = await start();
	expect(badExits()).toBe(1);
	await afterClose.close();
});

test("opening it a second time leaves the running copy and its hotkeys alone", async () => {
	const first = await start();
	const before = readLog();
	const electronPath = await first.evaluate(() => process.execPath);
	const second = spawn(electronPath, [path.join(ROOT, "dist-electron/main.js"), "--no-sandbox"], {
		env: {
			...process.env,
			HOME: home,
			XDG_CONFIG_HOME: path.join(home, "config"),
			HEADLESS: "true",
		},
	});
	expect(await new Promise((resolve) => second.once("exit", resolve))).toBe(0);
	expect(readLog().slice(before.length)).not.toContain("is taken or not valid");
	expect(first.process().exitCode).toBeNull();
	await first.close();
});
