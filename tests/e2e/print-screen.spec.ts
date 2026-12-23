import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { endApp, launchApp, makeHome, windowOf } from "./launch";

/** The Print Screen key belongs to Windows until the person gives it to ClipKeep. */
let home: string;
let app: ElectronApplication;
let hud: Page;
let library: Page;

test.beforeEach(async () => {
	home = makeHome();
	({ app, hud } = await launchApp(home));
	await hud.evaluate(() => window.clipkeep.openLibrary());
	library = await windowOf(app, "library");
	await library.getByTestId("library-settings-tab").click();
});
test.afterEach(() => endApp(app, home));

const isTaken = () =>
	app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered("PrintScreen"));

test("takes the key when asked to, and gives it back", async () => {
	const choice = library.getByLabel("Print Screen key");
	await expect(choice).toHaveValue("windows");
	expect(await isTaken()).toBe(false);

	await choice.selectOption("screenshotArea");
	await expect(library.getByText("The hotkeys above keep working too")).toBeVisible();
	expect(await isTaken()).toBe(true);
	if (process.env.SHOTS) {
		await library.screenshot({ path: path.join(process.env.SHOTS, "print-screen.png") });
	}

	await choice.selectOption("windows");
	await expect(library.getByText("instead of opening Snipping Tool")).toBeVisible();
	expect(await isTaken()).toBe(false);
});

test("says when another app has the key, and takes it once that app lets go", async () => {
	// Stand in for the other app: Electron refuses the key until `free` is set.
	await app.evaluate(({ globalShortcut }) => {
		const register = globalShortcut.register.bind(globalShortcut);
		globalShortcut.register = ((key: string, run: () => void) =>
			(key !== "PrintScreen" || "free" in globalThis) && register(key as never, run)) as never;
	});
	await library.getByLabel("Print Screen key").selectOption("screenshotScreen");
	await expect(library.getByText("Another app has this key")).toBeVisible();
	if (process.env.SHOTS) {
		await library.screenshot({ path: path.join(process.env.SHOTS, "print-screen-taken.png") });
	}

	await app.evaluate(({ BrowserWindow }) => {
		Object.assign(globalThis, { free: true });
		const library = BrowserWindow.getAllWindows().find((win) =>
			win.webContents.getURL().includes("windowType=library"),
		);
		library?.emit("focus");
	});
	await expect(library.getByText("Another app has this key")).toBeHidden();
	expect(await isTaken()).toBe(true);
});

test("is taken back after something else took it away", async () => {
	await library.getByLabel("Print Screen key").selectOption("screenshotArea");
	await expect.poll(isTaken).toBe(true);
	// Windows does this without telling Electron. Here Electron at least knows it is gone.
	await app.evaluate(({ globalShortcut }) => globalShortcut.unregister("PrintScreen"));
	expect(await isTaken()).toBe(false);
	await expect.poll(isTaken, { timeout: 5000 }).toBe(true);

	// Given back to Windows, it is left alone.
	await library.getByLabel("Print Screen key").selectOption("windows");
	await expect.poll(isTaken).toBe(false);
	await library.waitForTimeout(2500);
	expect(await isTaken()).toBe(false);
});

test("can be part of a hotkey, but on its own it is chosen in the list", async () => {
	const release = (ctrlKey: boolean) =>
		library.evaluate(
			(ctrl) =>
				window.dispatchEvent(
					new KeyboardEvent("keyup", { key: "PrintScreen", code: "PrintScreen", ctrlKey: ctrl }),
				),
			ctrlKey,
		);
	await library.getByRole("button", { name: "Ctrl + Alt + 6" }).click();
	await expect(library.getByRole("button", { name: "Press keys…" })).toBeVisible();
	await release(false);
	await expect(library.getByText("Choose what Print Screen does in the list below.")).toBeVisible();
	await release(true);
	await expect(library.getByRole("button", { name: "Ctrl + PrintScreen" })).toBeVisible();
});
