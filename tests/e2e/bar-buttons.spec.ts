import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import {
	endApp,
	filesIn,
	isOpen,
	launchApp,
	libraryIn,
	makeHome,
	picksWholeScreen,
	windowOf,
} from "./launch";

let home: string;
let app: ElectronApplication;
let hud: Page;

test.beforeEach(async () => {
	home = makeHome();
	({ app, hud } = await launchApp(home));
});
test.afterEach(() => endApp(app, home));

const record = () => hud.getByTestId("launch-record-button");
const running = () => record().filter({ hasText: ":" });
const recordings = () => filesIn(libraryIn(home), ".mp4").length;

test("record asks what to record, and starts once that is chosen", async () => {
	await expect(record()).toBeEnabled();
	await record().click();
	let picker = await windowOf(app, "source-selector");
	await picker.getByTestId("source-selector-cancel-button").click();
	await expect.poll(() => isOpen(app, "source-selector")).toBe(false);
	await hud.waitForTimeout(500);
	await expect(running()).toHaveCount(0);

	// Choosing with the other button is only choosing.
	await record().click();
	picker = await windowOf(app, "source-selector");
	await hud.getByTestId("launch-source-selector-button").click();
	await record().click();
	await picksWholeScreen(picker);
	await running().waitFor();
	await hud.waitForTimeout(1200);
	await record().click();
	await expect.poll(recordings, { timeout: 15_000 }).toBe(1);

	// From then on it starts straight away.
	await record().click();
	await running().waitFor();
	expect(isOpen(app, "source-selector")).toBe(false);
	await hud.waitForTimeout(1200);
	await record().click();
	await expect.poll(recordings, { timeout: 15_000 }).toBe(2);
});

test("choosing a screen with its own button doesn't record", async () => {
	await record().click();
	const picker = await windowOf(app, "source-selector");
	await hud.getByTestId("launch-source-selector-button").click();
	await picksWholeScreen(picker);
	await expect.poll(() => isOpen(app, "source-selector")).toBe(false);
	await hud.waitForTimeout(700);
	await expect(running()).toHaveCount(0);
});

test("library and settings have their own buttons, and the language is a setting", async () => {
	await expect(hud.getByTestId("launch-minimize-button")).toHaveAttribute("title", "Minimize");
	await hud.getByTestId("launch-settings-button").click();
	const library = await windowOf(app, "library");
	await library.getByLabel("Language").selectOption("es");
	await expect(hud.getByTestId("launch-minimize-button")).toHaveAttribute("title", "Minimizar");
	await hud.getByTestId("launch-library-button").click();
	await expect(library.getByText("Nothing captured yet")).toBeVisible();
	await hud.getByTestId("launch-settings-button").click();
	await expect(library.getByLabel("Language")).toHaveValue("es");
	if (process.env.SHOTS) await hud.screenshot({ path: `${process.env.SHOTS}/bar.png` });
});

test("minimise goes to the taskbar, and closing it there quits", async () => {
	const calls = () => app.evaluate(() => (globalThis as { calls?: string[] }).calls);
	await app.evaluate(({ BrowserWindow }) => {
		const seen: string[] = [];
		(globalThis as { calls?: string[] }).calls = seen;
		const bar = BrowserWindow.getAllWindows().find((win) =>
			win.webContents.getURL().includes("hud-overlay"),
		);
		if (!bar) throw new Error("no bar");
		bar.setSkipTaskbar = (skip) => void seen.push(`skip ${skip}`);
		bar.minimize = () => void seen.push("minimise");
	});
	await hud.getByTestId("launch-minimize-button").click();
	await expect.poll(calls).toEqual(["skip false", "minimise"]);

	const program = app.process();
	const gone = new Promise((resolve) => program.once("exit", resolve));
	await app
		.evaluate(({ BrowserWindow }) => {
			setTimeout(() => {
				for (const win of BrowserWindow.getAllWindows()) {
					if (win.webContents.getURL().includes("hud-overlay")) win.close();
				}
			}, 50);
		})
		.catch(() => undefined);
	await gone;
});
