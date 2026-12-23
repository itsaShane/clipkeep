import fs from "node:fs";
import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { endApp, filesIn, isPicking, launchApp, libraryIn, makeHome } from "./launch";

/** The area selector is loaded in advance, so that it can appear at once. */
let home: string;
let app: ElectronApplication;
let hud: Page;
let userData: string;

test.beforeEach(async () => {
	home = makeHome();
	({ app, hud, userData } = await launchApp(home));
});
test.afterEach(() => endApp(app, home));

const inMain = (work: "count" | "crash" | "close" | "resize" | "ids") =>
	app.evaluate(({ BrowserWindow, screen }, what) => {
		const selectors = BrowserWindow.getAllWindows().filter((win) =>
			win.webContents.getURL().includes("area-overlay"),
		);
		if (what === "crash") for (const win of selectors) win.webContents.forcefullyCrashRenderer();
		if (what === "close") for (const win of selectors) win.destroy();
		if (what === "resize") {
			screen.emit("display-metrics-changed", {}, screen.getPrimaryDisplay(), ["bounds"]);
		}
		return selectors.map((win) => win.id).join();
	}, work);
const logged = () =>
	fs
		.readFileSync(path.join(userData, "logs", "clipkeep.log"), "utf8")
		.split("\n")
		.filter((line) => line.includes("Area selector shown"));

/** Ask for an area, click to take the whole screen, and wait for the picture to be saved. */
async function pick() {
	const before = filesIn(libraryIn(home), ".png").length;
	void hud.evaluate(() => window.clipkeep.captureArea("screenshot")).catch(() => undefined);
	await expect.poll(() => isPicking(app)).toBe(true);
	const visible = await Promise.all(
		app
			.windows()
			.filter((page) => page.url().includes("area-overlay"))
			.map(async (page) => ((await page.getByTestId("area-overlay").count()) ? page : null)),
	);
	const overlay = visible.find(Boolean);
	if (!overlay) throw new Error("The selector has no picture");
	await overlay.mouse.click(300, 300).catch(() => undefined);
	await expect.poll(() => filesIn(libraryIn(home), ".png").length).toBe(before + 1);
	await expect.poll(() => isPicking(app)).toBe(false);
}

test("is ready before it is needed, each time with a new window", async () => {
	await expect.poll(() => inMain("ids")).not.toBe("");
	expect(await isPicking(app)).toBe(false);
	const first = await inMain("ids");
	await hud.waitForTimeout(700);
	await pick();
	await expect.poll(() => inMain("ids")).not.toBe("");
	expect(await inMain("ids")).not.toBe(first);
	await hud.waitForTimeout(700);
	await pick();
	expect(logged()).toHaveLength(2);
	expect(logged().join()).not.toContain("not loaded yet");
});

test("still opens after the one in waiting was closed or crashed, or straight away", async () => {
	await pick();
	expect(logged()[0]).toContain("not loaded yet");
	for (const trouble of ["crash", "close"] as const) {
		await expect.poll(() => inMain("ids")).not.toBe("");
		await hud.waitForTimeout(500);
		await inMain(trouble);
		await hud.waitForTimeout(200);
		await pick();
	}
	expect(logged()).toHaveLength(3);
});

test("is made again when a screen changes", async () => {
	await expect.poll(() => inMain("ids")).not.toBe("");
	const before = await inMain("ids");
	await inMain("resize");
	await expect.poll(() => inMain("ids")).toBe("");
	await expect.poll(() => inMain("ids")).not.toBe("");
	expect(await inMain("ids")).not.toBe(before);
	await pick();
});

test("doesn't keep the app from quitting", async () => {
	await expect.poll(() => inMain("ids")).not.toBe("");
	const exited = new Promise((resolve) => app.process().once("exit", resolve));
	await app.evaluate(({ app: a }) => a.quit()).catch(() => undefined);
	await exited;
});
