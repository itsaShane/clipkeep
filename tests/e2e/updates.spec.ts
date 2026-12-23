import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { endApp, launchApp, makeHome, windowOf } from "./launch";

/** Updates only ever go online, and only ever install, when the person says so. */
let home: string;
let app: ElectronApplication;
let hud: Page;
let userData: string;
let server: http.Server;
let asked: string[];
let zip: Buffer;

/** Stand in for GitHub and for Windows starting a program: a test can't install anything. */
const standIn = (port: number, notes: string) =>
	app.evaluate(
		(_electron, given) => {
			const load = process.getBuiltinModule;
			const { get } = load("node:http");
			load("node:https").get = ((url: URL, _options: object, callback: () => void) =>
				get(`http://127.0.0.1:${given.port}/${url.host}${url.pathname}`, callback)) as never;
			const processes = load("node:child_process");
			const { spawn } = processes;
			processes.spawn = ((file: string, args: string[]) => {
				load("node:fs").writeFileSync(given.notes, JSON.stringify([file, args]));
				return spawn("true");
			}) as never;
			load("node:module").syncBuiltinESMExports();
			Object.defineProperty(process, "platform", { value: "win32" });
		},
		{ port, notes },
	);

test.beforeEach(async () => {
	home = makeHome();
	const setup = path.join(home, "ClipKeep-Windows-Setup-99.0.0.exe");
	fs.writeFileSync(setup, "MZ a setup");
	execFileSync("zip", ["-qj", path.join(home, "a.zip"), setup]);
	zip = fs.readFileSync(path.join(home, "a.zip"));
	asked = [];
	server = http.createServer((request, response) => {
		asked.push(String(request.url));
		if (request.url?.startsWith("/github.com/")) {
			response.end(zip);
			return;
		}
		const name = "ClipKeep-Windows-Setup-99.0.0.zip";
		const digest = `sha256:${createHash("sha256").update(zip).digest("hex")}`;
		const browser_download_url = `https://github.com/download/${name}`;
		response.end(
			JSON.stringify({
				tag_name: "v99.0.0",
				assets: [{ name, digest, browser_download_url, size: zip.length }],
			}),
		);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	({ app, hud, userData } = await launchApp(home));
	await standIn((server.address() as AddressInfo).port, path.join(home, "started.json"));
});
test.afterEach(async () => {
	await endApp(app, home);
	server?.close();
});

const openSettings = async () => {
	await hud.evaluate(() => window.clipkeep.openLibrary());
	const library = await windowOf(app, "library");
	await library.getByTestId("library-settings-tab").click();
	return library;
};

test("checks, downloads and installs one click at a time", async () => {
	const library = await openSettings();
	await expect(library.getByLabel("Look for updates by itself")).toHaveValue("off");
	await library.waitForTimeout(500);
	expect(asked).toEqual([]);

	await library.getByRole("button", { name: "Check now" }).click();
	await expect(library.getByText("Version 99.0.0 is available")).toBeVisible();
	expect(asked).toEqual(["/api.github.com/repos/itsaShane/clipkeep/releases/latest"]);
	if (process.env.SHOTS) {
		await library.getByText("Version 99.0.0 is available").scrollIntoViewIfNeeded();
		await library.screenshot({ path: path.join(process.env.SHOTS, "update.png") });
	}

	await library.getByRole("button", { name: "Download", exact: true }).click();
	await expect(library.getByText("Version 99.0.0 is ready")).toBeVisible();
	const setup = path.join(userData, "updates", "ClipKeep-Windows-Setup-99.0.0.exe");
	expect(fs.readFileSync(setup, "utf8")).toBe("MZ a setup");
	const started = path.join(home, "started.json");
	expect(fs.existsSync(started)).toBe(false);

	const exited = new Promise((resolve) => app.process().once("exit", resolve));
	await library
		.getByRole("button", { name: "Restart and update" })
		.click()
		.catch(() => undefined);
	await exited;
	expect(JSON.parse(fs.readFileSync(started, "utf8"))).toEqual([
		setup,
		["/S", "--updated", "--force-run"],
	]);
});

test("choosing to go on recording also calls the update off", async () => {
	const library = await openSettings();
	await library.getByRole("button", { name: "Check now" }).click();
	await library.getByRole("button", { name: "Download", exact: true }).click();
	await expect(library.getByText("Version 99.0.0 is ready")).toBeVisible();
	await app.evaluate(({ dialog }) => {
		// The platform is only pretend, so this has to use the browser's own recorder.
		Object.defineProperty(process, "platform", { value: "linux" });
		dialog.showMessageBox = (async () => {
			Object.assign(globalThis, { wasAsked: true });
			return { response: 0, checkboxChecked: false };
		}) as typeof dialog.showMessageBox;
	});
	await hud.getByTestId("launch-record-area-button").click();
	const overlay = await windowOf(app, "area-overlay");
	await overlay.getByTestId("area-overlay").waitFor();
	await overlay.mouse.click(300, 300).catch(() => undefined);
	const timer = hud.getByRole("button", { name: /\d+:\d\d/ });
	await expect(timer).toBeVisible({ timeout: 15_000 });
	await hud.waitForTimeout(1500);

	await library.getByRole("button", { name: "Restart and update" }).click();
	await expect.poll(() => app.evaluate(() => "wasAsked" in globalThis)).toBe(true);
	await app.evaluate(({ BrowserWindow }) => {
		for (const win of BrowserWindow.getAllWindows()) {
			if (win.webContents.getURL().includes("hud-overlay")) {
				win.webContents.send("stop-recording-from-tray");
			}
		}
	});
	await windowOf(app, "saved-popup");
	const exited = new Promise((resolve) => app.process().once("exit", resolve));
	await app.evaluate(({ app: electronApp }) => electronApp.quit()).catch(() => undefined);
	await exited;
	expect(fs.existsSync(path.join(home, "started.json"))).toBe(false);
});

test("looks by itself only after that is chosen, and can go back offline", async () => {
	const library = await openSettings();
	const choice = library.getByLabel("Look for updates by itself");
	await choice.selectOption("download");
	await expect(library.getByText("Version 99.0.0 is ready")).toBeVisible();
	expect(asked).toHaveLength(2);
	expect(fs.existsSync(path.join(home, "started.json"))).toBe(false);
	await choice.selectOption("off");
	await library.waitForTimeout(500);
	expect(asked).toHaveLength(2);
	const saved = fs.readFileSync(path.join(userData, "clipkeep-settings.json"), "utf8");
	expect(JSON.parse(saved).updates).toBe("off");
});

test("a download that was tampered with is not used", async () => {
	const library = await openSettings();
	await library.getByRole("button", { name: "Check now" }).click();
	await expect(library.getByText("Version 99.0.0 is available")).toBeVisible();
	zip = Buffer.from(zip);
	zip[40] ^= 1;
	await library.getByRole("button", { name: "Download", exact: true }).click();
	await expect(library.getByText("The download doesn't match the release")).toBeVisible();
	expect(fs.readdirSync(path.join(userData, "updates"))).toEqual([]);
	await expect(library.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("a setup that changed on disk after it was checked is not started", async () => {
	const library = await openSettings();
	await library.getByRole("button", { name: "Check now" }).click();
	await library.getByRole("button", { name: "Download", exact: true }).click();
	await expect(library.getByText("Version 99.0.0 is ready")).toBeVisible();
	fs.appendFileSync(path.join(userData, "updates", "ClipKeep-Windows-Setup-99.0.0.exe"), "!");
	await app.evaluate(
		({ dialog }, told) => {
			dialog.showErrorBox = (title) =>
				process.getBuiltinModule("node:fs").writeFileSync(told, String(title));
		},
		path.join(home, "told.txt"),
	);
	const exited = new Promise((resolve) => app.process().once("exit", resolve));
	await library
		.getByRole("button", { name: "Restart and update" })
		.click()
		.catch(() => undefined);
	await exited;
	expect(fs.existsSync(path.join(home, "started.json"))).toBe(false);
	expect(fs.readFileSync(path.join(home, "told.txt"), "utf8")).toBe("The update wasn't installed");
});

test("a setup that was still in use at the start is deleted a little later", async () => {
	const left = path.join(userData, "updates");
	fs.mkdirSync(left, { recursive: true });
	fs.writeFileSync(path.join(left, "ClipKeep-Windows-Setup-0.0.1.exe"), "MZ an old setup");
	await expect.poll(() => fs.existsSync(left), { timeout: 45_000 }).toBe(false);
	expect(asked).toEqual([]);
});
