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
} from "@playwright/test";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const APP_ARGS = [
	path.join(ROOT, "dist-electron/main.js"),
	"--no-sandbox",
	"--enable-unsafe-swiftshader",
];

export const makeHome = () => fs.mkdtempSync(path.join(os.tmpdir(), "clipkeep-e2e-"));
export const envFor = (home: string) => ({
	...(process.env as Record<string, string>),
	HOME: home,
	XDG_CONFIG_HOME: path.join(home, "config"),
	HEADLESS: "false",
});
export const libraryIn = (home: string) => path.join(home, "Videos", "ClipKeep");
export const filesIn = (folder: string, extension: string) =>
	fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => name.endsWith(extension)) : [];

/** End the app and clear away its home folder, once it has stopped writing there. */
export async function endApp(app: ElectronApplication | undefined, home: string) {
	// Asking for the process of an app that has already quit throws.
	const running = await Promise.resolve()
		.then(() => app?.process())
		.catch(() => undefined);
	if (app && running && running.exitCode === null && running.signalCode === null) {
		const gone = new Promise((resolve) => running.once("exit", resolve));
		await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined);
		await Promise.race([gone, new Promise((resolve) => setTimeout(resolve, 5000))]);
	}
	fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

/** Start the real app with its own empty home folder, and wait for the recorder bar. */
export async function launchApp(home: string, ...args: string[]) {
	const app = await electron.launch({ args: [...APP_ARGS, ...args], env: envFor(home) });
	const hud = await windowOf(app, "hud-overlay");
	const userData = await app.evaluate(({ app: a }) => a.getPath("userData"));
	await expect.poll(() => fs.existsSync(path.join(userData, "bridge.json"))).toBe(true);
	return { app, hud, userData };
}

export async function windowOf(app: ElectronApplication, type: string): Promise<Page> {
	const find = () => app.windows().find((page) => page.url().includes(`windowType=${type}`));
	await expect.poll(() => Boolean(find()), { timeout: 20_000 }).toBe(true);
	const page = find();
	if (!page) throw new Error(`${type} window closed`);
	await page.waitForLoadState("domcontentloaded");
	return page;
}
export const isOpen = (app: ElectronApplication, type: string) =>
	app.windows().some((page) => page.url().includes(`windowType=${type}`));

/** Pick the first screen in the source picker, which closes it. */
export async function picksWholeScreen(picker: Page) {
	await picker.getByTestId("source-selector-card").first().click();
	await picker
		.getByTestId("source-selector-share-button")
		.click()
		.catch(() => undefined);
}

/** Whether the area selector is on screen. One that is not in use waits hidden. */
export const isPicking = (app: ElectronApplication) =>
	app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows().some(
			(win) => win.isVisible() && win.webContents.getURL().includes("area-overlay"),
		),
	);

/** A short plain video in a home folder. `sound` adds a beep at that many samples a second. */
export function makeClip(home: string, name: string, seconds = 2, sound?: number) {
	const file = path.join(home, name);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const codec = name.endsWith(".webm") ? ["-c:v", "libvpx", "-g", "15"] : ["-c:v", "libx264"];
	const beep = sound
		? ["-f", "lavfi", "-i", `sine=frequency=440:sample_rate=${sound}:d=${seconds}`]
		: [];
	execFileSync("ffmpeg", [
		...["-v", "error", "-f", "lavfi", "-i", `color=c=0x1040a0:s=320x180:r=30:d=${seconds}`],
		...[...beep, ...codec, "-pix_fmt", "yuv420p", file],
	]);
	return file;
}
export function makePicture(home: string, name: string, color = "red") {
	const file = path.join(libraryIn(home), name);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	execFileSync("ffmpeg", [
		...["-v", "error", "-f", "lavfi", "-i", `color=c=${color}:s=400x300`, "-frames:v", "1", file],
	]);
	return file;
}
export const pickMenu = (app: ElectronApplication, label: string) =>
	app.evaluate(({ Menu }, text) => {
		const file = Menu.getApplicationMenu()?.items.find((item) => item.label === "File");
		file?.submenu?.items.find((item) => item.label.startsWith(text))?.click();
	}, label);

/** The size of the picture on the clipboard. */
export const copiedSize = (app: ElectronApplication) =>
	app.evaluate(async ({ clipboard, nativeImage }) => {
		const [item] = await clipboard.read();
		const picture = await item.getType("image/png");
		return nativeImage.createFromBuffer(Buffer.from(await picture.arrayBuffer())).getSize();
	});
