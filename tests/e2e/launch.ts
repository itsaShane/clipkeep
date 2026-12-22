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

/** Start the real app with its own empty home folder, and wait for the recorder bar. */
export async function launchApp(home: string) {
	const app = await electron.launch({ args: APP_ARGS, env: envFor(home) });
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
