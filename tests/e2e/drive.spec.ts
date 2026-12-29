import fs from "node:fs";
import path from "node:path";
import {
	type ElectronApplication,
	_electron as electron,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { type FakeGoogle, startFakeGoogle } from "../fixtures/fakeGoogle";
import {
	APP_ARGS,
	endApp,
	envFor,
	isPicking,
	makeClip,
	makeHome,
	makePicture,
	windowOf,
} from "./launch";

/**
 * Uploading to a stand-in for Google. Needs a build that has a key for Google in it, which can be
 * a made-up one: CLIPKEEP_GOOGLE_CLIENT=tests/fixtures/fake-key.json npx vite build
 */
const hasDrive = fs
	.readFileSync(path.join(import.meta.dirname, "../../dist-electron/main.js"), "utf8")
	.includes("fake-client-for-tests");
test.skip(!hasDrive, "This build has no made-up key for Google");

let home: string;
let app: ElectronApplication;
let hud: Page;
let userData: string;
let google: FakeGoogle;

const start = async () => {
	app = await electron.launch({
		args: ["-r", path.join(import.meta.dirname, "../fixtures/standInForGoogle.cjs"), ...APP_ARGS],
		env: { ...envFor(home), FAKE_GOOGLE_PORT: String(google.port) },
	});
	hud = await windowOf(app, "hud-overlay");
	userData = await app.evaluate(({ app: a }) => a.getPath("userData"));
};
/** Quit the way a crash would, and start again with the same home folder. */
const startAgain = async () => {
	const gone = new Promise((resolve) => app.process().once("exit", resolve));
	app.process().kill("SIGKILL");
	await gone;
	await start();
};

test.beforeEach(async () => {
	home = makeHome();
	google = await startFakeGoogle();
	await start();
});
test.afterEach(async () => {
	await endApp(app, home);
	google?.stop();
});

const openSettings = async () => {
	await hud.evaluate(() => window.clipkeep.openLibrary("settings"));
	return windowOf(app, "library");
};
const connect = async () => {
	const library = await openSettings();
	await library.getByRole("button", { name: "Connect", exact: true }).click();
	await expect(library.getByText("Connected to someone@example.com")).toBeVisible();
	return library;
};
const shot = async (page: Page, name: string) => {
	if (process.env.SHOTS) {
		await page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) });
	}
};
const takeScreenshot = async () => {
	await hud.getByTestId("launch-screenshot-button").click();
	const overlay = await windowOf(app, "area-overlay");
	await overlay.getByTestId("area-overlay").waitFor();
	await expect.poll(() => isPicking(app)).toBe(true);
	await overlay.mouse.move(440, 250);
	await overlay.mouse.down();
	await overlay.mouse.move(700, 400);
	await overlay.mouse.move(840, 550);
	await overlay.mouse.up().catch(() => undefined);
	return windowOf(app, "saved-popup");
};
const savedFile = () => path.join(userData, "google-drive.bin");

test("has nothing to do with Google until it is connected, and forgets it afterwards", async () => {
	const picture = makePicture(home, "One.png");
	const library = await openSettings();
	await expect(library.getByText("Not connected")).toBeVisible();
	const choice = library.getByLabel("When a screenshot is taken");
	await expect(choice.locator("option[value=upload]")).toBeDisabled();
	await library.getByTestId("library-tab-all").click();
	await expect(library.getByTestId("library-item")).toHaveCount(1);
	await expect(library.getByTestId("drive-upload")).toHaveCount(0);
	const refused = await library.evaluate(
		(file) => window.clipkeep.uploadStep(file, "upload"),
		picture,
	);
	expect(refused.success).toBe(false);
	expect(google.asked).toEqual([]);
	expect(fs.existsSync(savedFile())).toBe(false);

	await library.getByTestId("library-settings-tab").click();
	await connect();
	await choice.selectOption("upload");
	await library.getByText("Connected to").scrollIntoViewIfNeeded();
	await shot(library, "drive-settings");
	expect(fs.existsSync(savedFile())).toBe(true);

	await library.getByRole("button", { name: "Disconnect" }).click();
	await expect(library.getByText("Not connected")).toBeVisible();
	await expect(choice).toHaveValue("popup");
	expect(fs.existsSync(savedFile())).toBe(false);
	await expect.poll(() => google.revoked).toEqual(["the-refresh-token"]);
});

test("uploads from the library, and gives the link", async () => {
	const picture = makePicture(home, "One.png");
	const library = await connect();
	await library.getByTestId("library-tab-all").click();
	await library.getByTestId("drive-upload").click();
	await expect(library.getByTestId("drive-link")).toBeVisible();
	await shot(library, "drive-library");
	const [[id, there]] = [...google.files];
	expect(there).toMatchObject({ name: "One.png", type: "image/png", parent: google.folders[0] });
	expect(there.data.equals(fs.readFileSync(picture))).toBe(true);

	await library.getByTestId("drive-link").click();
	const link = `https://drive.google.com/file/d/${id}/view`;
	expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(link);
	await library.getByTestId("drive-open").click();
	await expect
		.poll(() => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened.at(-1)))
		.toBe(link);

	// Neither names nor addresses end up in the problem log.
	const log = fs.readFileSync(path.join(userData, "logs", "clipkeep.log"), "utf8");
	expect(log).toContain("Uploaded");
	for (const secret of ["someone@example.com", "One.png", "the-refresh-token", id, "a-code"]) {
		expect(log).not.toContain(secret);
	}
});

test("uploads a new screenshot by itself when that is the choice", async () => {
	const library = await connect();
	await library.getByLabel("When a screenshot is taken").selectOption("upload");
	google.slowMs = 1500;
	const popup = await takeScreenshot();
	await expect(popup.getByTestId("drive-progress")).toBeVisible();
	await shot(popup, "drive-popup-sending");
	await expect(popup.getByTestId("drive-link")).toBeVisible();
	await shot(popup, "drive-popup-done");
	expect(google.files.size).toBe(1);
});

test("goes on after a lost connection and a restart, and can be called off", async () => {
	const picture = makePicture(home, "One.png");
	fs.appendFileSync(picture, Buffer.alloc(2_000_000, 7));
	let library = await connect();
	await library.getByTestId("library-tab-all").click();
	google.cutAfter = 500_000;
	await library.getByTestId("drive-upload").click();
	await expect(library.getByText("It will go on by itself later")).toBeVisible();
	expect(google.files.size).toBe(0);
	await startAgain();
	library = await openSettings();
	await library.getByTestId("library-tab-all").click();
	await expect(library.getByTestId("drive-link")).toBeVisible({ timeout: 30_000 });
	expect(google.sessions.size).toBe(1);
	expect([...google.files.values()][0].data.equals(fs.readFileSync(picture))).toBe(true);

	makePicture(home, "Two.png", "blue");
	google.slowMs = 5000;
	await library.evaluate(() => window.dispatchEvent(new Event("focus")));
	await library.getByTestId("drive-upload").click();
	await library.getByTestId("drive-cancel").click();
	await expect(library.getByTestId("drive-upload")).toBeVisible();
	await library.waitForTimeout(500);
	expect(google.files.size).toBe(1);
});

test("says why it stopped", async () => {
	makePicture(home, "One.png");
	const library = await connect();
	await library.getByTestId("library-tab-all").click();
	google.refuse.push({ at: "/upload/", status: 403, reason: "storageQuotaExceeded" });
	await library.getByTestId("drive-upload").click();
	await expect(library.getByText("Your Google storage is full")).toBeVisible();
	await library.getByRole("button", { name: "Try again" }).click();
	await expect(library.getByTestId("drive-link")).toBeVisible();
});

test("waits when Google ends the access, until the person connects again", async () => {
	makePicture(home, "One.png");
	const library = await connect();
	google.refuse.push(
		{ at: "GET /www.googleapis.com/drive/v3/files", status: 401, reason: "authError" },
		{ at: "/token", status: 400, reason: "invalid_grant" },
	);
	await library.getByTestId("library-tab-all").click();
	await library.getByTestId("drive-upload").click();
	await expect(library.getByText("Google signed ClipKeep out")).toBeVisible();
	await library.getByTestId("library-settings-tab").click();
	await library.getByRole("button", { name: "Connect again" }).click();
	await expect(library.getByText("Connected to someone@example.com")).toBeVisible();
	await library.getByTestId("library-tab-all").click();
	await expect(library.getByTestId("drive-link")).toBeVisible();
});

test("uploads from the screenshot editor, with the changes in it", async () => {
	const picture = makePicture(home, "One.png");
	const before = fs.readFileSync(picture);
	await (await connect()).close();
	await hud.evaluate((file) => window.clipkeep.editItem(file), picture);
	const editor = await windowOf(app, "annotate");
	const canvas = editor.getByTestId("annotate-canvas");
	await expect(canvas).toBeVisible();
	await editor.getByTestId("tool-redact").click();
	const box = await canvas.boundingBox();
	if (!box) throw new Error("no canvas");
	await editor.mouse.move(box.x + 20, box.y + 20);
	await editor.mouse.down();
	await editor.mouse.move(box.x + 60, box.y + 60);
	await editor.mouse.move(box.x + 120, box.y + 120);
	await editor.mouse.up();
	await shot(editor, "drive-annotate");
	await editor.getByTestId("annotate-upload").click();
	await expect(editor.getByText("Saved, and on its way to your Drive")).toBeVisible();
	await expect.poll(() => google.files.size).toBe(1);
	const [there] = [...google.files.values()];
	expect(there.data.equals(before)).toBe(false);
	expect(there.data.equals(fs.readFileSync(picture))).toBe(true);
});

for (const format of ["mp4", "gif"]) {
	test(`uploads an exported ${format}, also from outside the library`, async () => {
		const video = makeClip(home, "Videos/ClipKeep/One.mp4", 1);
		const exported = path.join(home, "Desktop", `Exported.${format}`);
		await (await connect()).close();
		await app.evaluate(({ dialog }, filePath) => {
			dialog.showSaveDialog = (async () => ({
				canceled: false,
				filePath,
			})) as typeof dialog.showSaveDialog;
		}, exported);
		await hud.evaluate((file) => window.clipkeep.editItem(file), video);
		const editor = await windowOf(app, "editor");
		await expect(editor.getByText("Loading video...")).not.toBeVisible({ timeout: 15_000 });
		// Only what the editor made, or what is in the library.
		const refused = await editor.evaluate(
			(file) => window.clipkeep.uploadStep(file, "upload"),
			makeClip(home, "Desktop/Other.mp4", 1),
		);
		expect(refused.success).toBe(false);
		await editor.getByTestId("testId-export-panel-button").click();
		await editor.getByTestId(`testId-${format}-format-button`).click();
		if (format === "mp4") await editor.getByRole("button", { name: /^720p/ }).click();
		await editor.getByTestId("testId-export-button").click();
		const offer = editor.getByRole("button", { name: "Upload to Drive" });
		await expect(offer).toBeVisible({ timeout: 90_000 });
		await editor.waitForTimeout(500);
		await shot(editor, `drive-exported-${format}`);
		await offer.click();
		await expect(editor.getByTestId("drive-link")).toBeVisible({ timeout: 15_000 });
		await editor.waitForTimeout(500);
		await shot(editor, `drive-exported-${format}-done`);
		const [there] = [...google.files.values()];
		expect(there.name).toBe(`Exported.${format}`);
		expect(there.type).toBe(format === "mp4" ? "video/mp4" : "image/gif");
		expect(there.data.equals(fs.readFileSync(exported))).toBe(true);
	});
}

test("doesn't stay on screen without internet, and uploads later", async () => {
	const library = await connect();
	await library.getByLabel("When a screenshot is taken").selectOption("upload");
	google.offline = true;
	const popup = await takeScreenshot();
	await expect(popup.getByText("It will go on by itself later")).toBeVisible();
	await shot(popup, "drive-popup-offline");
	await popup.waitForEvent("close", { timeout: 45_000 });
	google.offline = false;
	await expect.poll(() => google.files.size, { timeout: 45_000 }).toBe(1);
});

test("says so when the account can't be read any more, and goes on once it is connected", async () => {
	let library = await connect();
	await library.getByLabel("When a screenshot is taken").selectOption("upload");
	await library.getByLabel("When a recording stops").selectOption("upload");
	fs.writeFileSync(savedFile(), "something else");
	await startAgain();
	library = await openSettings();
	// It looks again a few times first.
	await expect(library.getByLabel("When a screenshot is taken")).toHaveValue("upload");
	await expect(library.getByText("The saved connection can't be read")).toBeVisible({
		timeout: 40_000,
	});
	await expect(library.getByLabel("When a screenshot is taken")).toHaveValue("upload");
	await library.getByRole("button", { name: "Connect", exact: true }).click();
	await expect(library.getByText("Connected to someone@example.com")).toBeVisible();
	await takeScreenshot();
	await expect.poll(() => google.files.size).toBe(1);

	// Without the file there is no account, and so nothing to upload to.
	fs.rmSync(savedFile());
	await startAgain();
	library = await openSettings();
	await expect(library.getByLabel("When a screenshot is taken")).toHaveValue("popup");
	await expect(library.getByLabel("When a recording stops")).toHaveValue("popup");
});

test("keeps the name of a file that is gone out of the problem log", async () => {
	const picture = makePicture(home, "Secret plan.png");
	const library = await connect();
	fs.rmSync(picture);
	const result = await library.evaluate(
		(file) => window.clipkeep.uploadStep(file, "upload"),
		picture,
	);
	expect(result).toEqual({ success: false, error: "The upload didn't work" });
	const log = () => fs.readFileSync(path.join(userData, "logs", "clipkeep.log"), "utf8");
	await expect.poll(log).toContain("ENOENT");
	expect(log()).not.toContain("Secret plan");
});

test("keeps new captures for later while Google has signed it out", async () => {
	const library = await connect();
	await library.getByLabel("When a screenshot is taken").selectOption("upload");
	google.refuse.push(
		{ at: "GET /www.googleapis.com/drive/v3/files", status: 401, reason: "authError" },
		{ at: "/token", status: 400, reason: "invalid_grant" },
	);
	await (await takeScreenshot()).getByText("Google signed ClipKeep out").waitFor();
	const second = await takeScreenshot();
	await second.getByText("Google signed ClipKeep out").waitFor();
	await shot(second, "drive-popup-lost");
	expect(google.files.size).toBe(0);
	await library.getByRole("button", { name: "Connect again" }).click();
	await expect.poll(() => google.files.size).toBe(2);
});

test("sends one after the other, also when the account is connected again meanwhile", async () => {
	const pictures = ["red", "blue"].map((color) => makePicture(home, `${color}.png`, color));
	const library = await connect();
	google.slowMs = 1500;
	const upload = (file: string) =>
		library.evaluate((target) => window.clipkeep.uploadStep(target, "upload"), file);
	const statuses = () =>
		library.evaluate(async () =>
			Object.values((await window.clipkeep.driveState()).uploads).map(({ status }) => status),
		);
	for (const picture of pictures) await upload(picture);
	await expect.poll(() => google.sessions.size).toBe(1);
	expect(await statuses()).toEqual(["uploading", "waiting"]);
	await library.evaluate(() => window.clipkeep.driveStep("connect"));
	await expect.poll(statuses, { timeout: 15_000 }).toEqual(["done", "done"]);
	const names = [...google.files.values()].map(({ name }) => name).sort();
	expect(names).toEqual(["blue.png", "red.png"]);

	// Another account has nothing to do with what the last one uploaded.
	google.email = "another@example.com";
	await library.evaluate(() => window.clipkeep.driveStep("connect"));
	await expect(library.getByText("Connected to another@example.com")).toBeVisible();
	expect(await statuses()).toEqual([]);
});

test("keeps the link when exporting again doesn't work", async () => {
	const library = await connect();
	const file = path.join(home, "Desktop", "Again.mp4");
	fs.mkdirSync(path.dirname(file));
	await app.evaluate(({ dialog }, filePath) => {
		dialog.showSaveDialog = (async () => ({
			canceled: false,
			filePath,
		})) as typeof dialog.showSaveDialog;
	}, file);
	await hud.evaluate(
		(clip) => window.clipkeep.editItem(clip),
		makeClip(home, "Videos/ClipKeep/One.mp4", 1),
	);
	const editor = await windowOf(app, "editor");
	const write = () =>
		editor.evaluate(async () => {
			const { path: chosen } = await window.electronAPI.pickExportSavePath("Again.mp4");
			return window.electronAPI.writeExportToPath(new ArrayBuffer(1000), chosen ?? "");
		});
	const status = () =>
		library.evaluate(
			async (target) => (await window.clipkeep.driveState()).uploads[target]?.status,
			file,
		);
	expect((await write()).success).toBe(true);
	await editor.evaluate((target) => window.clipkeep.uploadStep(target, "upload"), file);
	await expect.poll(status).toBe("done");
	fs.rmSync(file);
	fs.mkdirSync(file);
	expect((await write()).success).toBe(false);
	expect(await status()).toBe("done");
	fs.rmdirSync(file);
	expect((await write()).success).toBe(true);
	expect(await status()).toBeUndefined();
});
