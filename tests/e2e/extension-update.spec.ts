import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	type BrowserContext,
	type CDPSession,
	chromium,
	type ElectronApplication,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { launchApp, makeHome, windowOf } from "./launch";

/** The extension comes with the app. An update must replace it and keep what a person saved. */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ID = "dagnabhaneanobhpmchinepcdabckbdm";

test.describe.configure({ mode: "serial" });
let home: string;
let app: ElectronApplication;
let hud: Page;
let context: BrowserContext;
let cdp: CDPSession;
let server: http.Server;
let url: string;
let folder: string;

/** Chrome's Load unpacked button, without the folder window. */
const loadUnpacked = async (from: string) =>
	(await cdp.send("Extensions.loadUnpacked" as never, { path: from } as never)) as { id: string };
const worker = async () => {
	const find = () => context.serviceWorkers().find((item) => item.url().includes(ID));
	await expect.poll(() => Boolean(find())).toBe(true);
	const found = find();
	if (!found) throw new Error("no extension");
	return found;
};
const setVersion = (where: string, version: string) => {
	const file = path.join(where, "manifest.json");
	const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
	// A test can't press the browser's own toolbar button, which is what allows a page.
	fs.writeFileSync(
		file,
		JSON.stringify({ ...manifest, version, host_permissions: ["http://127.0.0.1/*"] }),
	);
};
const running = async () =>
	(await worker()).evaluate(() => chrome.runtime.getManifest().version).catch(() => "restarting");
const toPage = async (message: object) =>
	(await worker()).evaluate(async (payload) => {
		const [tab] = await chrome.tabs.query({ url: "http://127.0.0.1/*" });
		await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
		return chrome.tabs.sendMessage(tab.id, payload);
	}, message);
const blurOf = (page: Page) =>
	page.locator("h1").evaluate((element) => getComputedStyle(element).filter);

test.beforeAll(async () => {
	home = makeHome();
	const launched = await launchApp(home);
	({ app, hud } = launched);
	folder = path.join(launched.userData, "extension");
	server = http.createServer((_request, response) => {
		response.setHeader("content-type", "text/html");
		response.end("<!doctype html><title>Clients</title><h1>Acme</h1>");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
	// The switch at the top of the browser's extensions page. Without it, reloading turns off
	// extensions that were loaded from a folder.
	const profile = path.join(home, "profile");
	fs.mkdirSync(path.join(profile, "Default"), { recursive: true });
	fs.writeFileSync(
		path.join(profile, "Default", "Preferences"),
		JSON.stringify({ extensions: { ui: { developer_mode: true } } }),
	);
	context = await chromium.launchPersistentContext(profile, {
		channel: "chromium",
		executablePath: process.env.CHROMIUM_PATH,
		ignoreDefaultArgs: ["--disable-extensions"],
		args: ["--enable-unsafe-extension-debugging"],
	});
	const browser = context.browser();
	if (!browser) throw new Error("no browser");
	cdp = await browser.newBrowserCDPSession();
});

test.afterAll(async () => {
	await context?.close();
	server?.close();
	await app?.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined);
	fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test("Settings walks through the setup, with the extension already in its folder", async () => {
	const files = (from: string) => (fs.readdirSync(from, { recursive: true }) as string[]).sort();
	await expect.poll(() => files(folder)).toEqual(files(path.join(ROOT, "extension")));

	await hud.evaluate(() => window.clipkeep.openLibrary());
	const library = await windowOf(app, "library");
	await library.getByTestId("library-settings-tab").click();
	await library.getByRole("button", { name: "Set up", exact: true }).click();
	const copied = () => app.evaluate(({ clipboard }) => clipboard.readText());
	await library.getByRole("button", { name: "Copy for Chrome or Brave" }).click();
	await expect.poll(copied).toBe("chrome://extensions");
	await library.getByRole("button", { name: "Copy folder" }).click();
	await expect.poll(copied).toBe(folder);
	if (process.env.SHOTS) {
		await library.screenshot({ path: path.join(process.env.SHOTS, "ext-setup.png") });
	}
});

test("loading it from another folder replaces the old copy and keeps its blurs", async () => {
	const older = path.join(home, "Desktop", "ClipKeep Blur");
	fs.cpSync(path.join(ROOT, "extension"), older, { recursive: true });
	setVersion(older, "0.2.0");
	setVersion(folder, "0.3.0");
	expect((await loadUnpacked(older)).id).toBe(ID);
	await expect.poll(running).toBe("0.2.0");

	const page = await context.newPage();
	await page.goto(url);
	await toPage({ type: "pick" });
	await page.locator("h1").click();
	await expect.poll(() => blurOf(page)).toContain("blur");
	await page.keyboard.press("Escape");

	expect((await loadUnpacked(folder)).id).toBe(ID);
	await expect.poll(running).toBe("0.3.0");
	expect(
		context.serviceWorkers().filter((item) => item.url().includes("background.js")),
	).toHaveLength(1);
	// The open tab never shows what was hidden, and the new copy knows about it.
	expect(await blurOf(page)).toContain("blur");
	await expect
		.poll(async () =>
			(await worker()).evaluate(async () => {
				const [tab] = await chrome.tabs.query({ url: "http://127.0.0.1/*" });
				return chrome.tabs.sendMessage(tab.id, { type: "state" }).catch(() => null);
			}),
		)
		.toMatchObject({ count: 1 });
	expect(await blurOf(page)).toContain("blur");
	await toPage({ type: "clear", host: new URL(url).host });
	await expect.poll(() => blurOf(page)).toBe("none");
	await page.close();
});

test("offers to finish when ClipKeep has replaced the files", async () => {
	setVersion(folder, "0.4.0");
	const popup = await context.newPage();
	await popup.goto(`chrome-extension://${ID}/popup.html`);
	// Updating closes this page, sometimes before the click has been reported as done.
	const finish = popup.getByRole("button", { name: "Finish updating this extension" });
	await expect(finish).toBeVisible();
	await finish.click().catch(() => undefined);
	// Its background part only starts when something needs it, so ask the popup.
	const again = await context.newPage();
	await expect
		.poll(async () => {
			await again.goto(`chrome-extension://${ID}/popup.html`).catch(() => undefined);
			return again.evaluate(() => chrome.runtime?.getManifest?.().version).catch(() => null);
		})
		.toBe("0.4.0");
	await again.waitForTimeout(400);
	await expect(again.locator("#update")).toBeHidden();
});
