import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	type BrowserContext,
	chromium,
	type ElectronApplication,
	expect,
	type Page,
	test,
} from "@playwright/test";
import {
	APP_ARGS,
	envFor,
	filesIn,
	isPicking,
	launchApp,
	libraryIn,
	makeHome,
	windowOf,
} from "./launch";

/**
 * The extension's capture buttons, through a real browser's native messaging to the real app.
 * The installed app registers itself with the browsers; the tests do that step by hand.
 */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const EXTENSION = path.join(ROOT, "extension");

test.describe.configure({ mode: "serial" });
let home: string;
let userData: string;
let hud: Page;
let app: ElectronApplication | null = null;
let context: BrowserContext;
let extensionId: string;

const captured = (extension: string) => filesIn(libraryIn(home), extension).length;
const openPopup = async (): Promise<Page> => {
	const page = await context.newPage();
	// In a tab the popup can't close itself the way the real one does, so take note instead.
	await page.addInitScript(() => {
		window.close = () => {
			document.title = "closed";
		};
	});
	await page.setViewportSize({ width: 328, height: 420 });
	await page.goto(`chrome-extension://${extensionId}/popup.html`);
	return page;
};
const press = async (name: string) => {
	const popup = await openPopup();
	await popup.getByRole("button", { name, exact: true }).click();
	await expect(popup).toHaveTitle("closed", { timeout: 30_000 });
	await popup.close();
};

test.beforeAll(async () => {
	home = makeHome();
	({ app, hud, userData } = await launchApp(home));

	const profile = path.join(home, "profile");
	const host = path.join(home, "host.sh");
	const electronPath = await app.evaluate(() => process.execPath);
	fs.writeFileSync(
		host,
		// Some wrappers around Chromium change the home folder, so set it again.
		`#!/bin/sh
export HOME="${home}" XDG_CONFIG_HOME="${home}/config" ELECTRON_RUN_AS_NODE=1
exec "${electronPath}" "${ROOT}/native-host/host.cjs"
`,
		{ mode: 0o755 },
	);
	context = await chromium.launchPersistentContext(profile, {
		channel: "chromium",
		executablePath: process.env.CHROMIUM_PATH,
		args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
		env: {
			...envFor(home),
			CLIPKEEP_DATA_DIR: userData,
			CLIPKEEP_APP_ARGS: JSON.stringify(APP_ARGS),
		},
	});
	const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
	extensionId = new URL(worker.url()).host;
	fs.writeFileSync(path.join(home, "host.txt"), host);
});

test.afterAll(async () => {
	await context?.close();
	await app?.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined);
	fs.rmSync(home, { recursive: true, force: true });
});

test("says what to do when ClipKeep isn't installed", async () => {
	const popup = await openPopup();
	await expect(popup.getByText("These buttons need the ClipKeep app")).toBeVisible();
	await expect(popup.getByRole("button", { name: "Screenshot area" })).toBeDisabled();
	await expect(popup.getByRole("button", { name: "Record screen" })).toBeDisabled();
	if (process.env.SHOTS) {
		await popup.screenshot({ path: path.join(process.env.SHOTS, "ext-popup-missing.png") });
	}
	await popup.close();

	// From here on it is installed.
	const hosts = path.join(home, "profile", "NativeMessagingHosts");
	fs.mkdirSync(hosts, { recursive: true });
	fs.writeFileSync(
		path.join(hosts, "com.clipkeep.app.json"),
		JSON.stringify({
			name: "com.clipkeep.app",
			description: "test",
			path: fs.readFileSync(path.join(home, "host.txt"), "utf8"),
			type: "stdio",
			allowed_origins: [`chrome-extension://${extensionId}/`],
		}),
	);
});

test("takes a screenshot and copies it", async () => {
	await press("Screenshot screen");
	await expect.poll(() => captured(".png"), { timeout: 15_000 }).toBe(1);
	const { version } = JSON.parse(fs.readFileSync(path.join(EXTENSION, "manifest.json"), "utf8"));
	const seen = async () =>
		(await hud.evaluate(() => window.clipkeep.getSettings())).settings.extensionSeen;
	await expect.poll(seen).toBe(version);
	const size = await app?.evaluate(({ clipboard }) => clipboard.readImage().getSize());
	expect(size?.width).toBeGreaterThan(600);
});

test("starts a recording, refuses a second, and stops it", async () => {
	await press("Record screen");
	await expect
		.poll(
			async () => {
				const popup = await openPopup();
				await expect(popup.locator("#stop")).toBeVisible();
				const label = await popup.locator("#stop").textContent();
				if (process.env.SHOTS && label === "Stop recording") {
					await popup.screenshot({ path: path.join(process.env.SHOTS, "ext-popup-stop.png") });
				}
				await popup.close();
				return label;
			},
			{ timeout: 20_000 },
		)
		.toBe("Stop recording");
	const popup = await openPopup();
	const reply = await popup.evaluate(() =>
		chrome.runtime.sendMessage({ type: "app", action: "recordScreen" }),
	);
	expect(reply).toMatchObject({ success: false, state: "recording" });
	await popup.close();
	await context.pages()[0]?.waitForTimeout(1500);

	await press("Stop recording");
	await expect.poll(() => captured(".mp4"), { timeout: 30_000 }).toBe(1);
	const [name] = filesIn(libraryIn(home), ".mp4");
	const duration = execFileSync("ffprobe", [
		...["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0"],
		path.join(libraryIn(home), name),
	]);
	expect(Number(duration)).toBeGreaterThan(1);
});

test("calls off choosing an area", async () => {
	await press("Record area");
	if (!app) throw new Error("no app");
	const running = app;
	await expect.poll(() => isPicking(running)).toBe(true);
	await press("Cancel");
	await expect.poll(() => isPicking(running)).toBe(false);
	const popup = await openPopup();
	await expect(popup.getByRole("button", { name: "Record area" })).toBeVisible();
	if (process.env.SHOTS) {
		await popup.screenshot({ path: path.join(process.env.SHOTS, "ext-popup.png") });
	}
	await popup.close();
});

test("answers only with the right token, and only to known actions", async () => {
	const bridge = JSON.parse(fs.readFileSync(path.join(userData, "bridge.json"), "utf8"));
	const send = (text: string) =>
		new Promise<string>((resolve) => {
			const socket = net.connect(bridge.address, () => socket.write(text));
			let answer = "";
			socket.on("data", (chunk) => {
				answer += chunk;
			});
			socket.on("error", () => undefined);
			socket.on("close", () => resolve(answer));
		});
	expect(await send('{"token":"00","action":"status"}\n')).toBe("");
	expect(await send('{"action":"status"}\n')).toBe("");
	expect(await send("null\n")).toBe("");
	expect(await send("x".repeat(5000))).toBe("");
	const { token } = bridge;
	expect(await send(`${JSON.stringify({ token, action: "status" })}\n`)).toContain("idle");
	expect(await send(`${JSON.stringify({ token, action: "openLibrary" })}\n`)).toContain("older");
	expect(fs.statSync(path.join(userData, "bridge.json")).mode & 0o077).toBe(0);
});

test("opens ClipKeep when it isn't running", async () => {
	test.setTimeout(60_000);
	await app?.evaluate(({ app: electronApp }) => electronApp.quit()).catch(() => undefined);
	await expect.poll(() => fs.existsSync(path.join(userData, "bridge.json"))).toBe(false);
	app = null;

	const popup = await openPopup();
	await expect(popup.getByRole("button", { name: "Screenshot screen" })).toBeVisible();
	await popup.waitForTimeout(1000);
	expect(fs.existsSync(path.join(userData, "bridge.json"))).toBe(false);
	await popup.close();

	const before = captured(".png");
	await press("Screenshot screen");
	const pid = Number(fs.readlinkSync(path.join(userData, "SingletonLock")).split("-").pop());
	try {
		await expect.poll(() => captured(".png"), { timeout: 15_000 }).toBe(before + 1);
	} finally {
		process.kill(pid);
	}
});
