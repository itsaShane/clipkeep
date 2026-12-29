import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import {
	endApp,
	filesIn,
	isOpen,
	isPicking,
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
	await expect(hud.getByTestId("launch-hide-button")).toHaveCount(0);
	await hud.waitForTimeout(1200);
	await record().click();
	await expect.poll(recordings, { timeout: 15_000 }).toBe(2);
});

for (const countdown of ["0", "3"]) {
	test(`the bar can't be hidden once a recording is on its way, countdown ${countdown}`, async () => {
		await hud.getByTestId("launch-settings-button").click();
		const library = await windowOf(app, "library");
		await library.getByLabel("Countdown before recording").selectOption(countdown);
		await hud.getByTestId("launch-source-selector-button").click();
		await picksWholeScreen(await windowOf(app, "source-selector"));
		await expect.poll(() => isOpen(app, "source-selector")).toBe(false);
		// Note every time the X comes or goes, however short.
		await hud.evaluate(() => {
			const seen: boolean[] = [];
			Object.assign(window, { seen });
			const look = () => {
				const isThere = document.querySelector('[data-testid="launch-hide-button"]') !== null;
				if (seen.at(-1) !== isThere) seen.push(isThere);
			};
			look();
			new MutationObserver(look).observe(document.body, { childList: true, subtree: true });
		});
		const seen = () => hud.evaluate(() => (window as unknown as { seen: boolean[] }).seen);
		await record().click();
		await running().waitFor();
		await hud.waitForTimeout(1200);
		expect(await seen()).toEqual([true, false]);
		await record().click();
		await expect(hud.getByTestId("launch-hide-button")).toBeVisible();
		await expect.poll(recordings, { timeout: 15_000 }).toBe(1);
	});
}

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
	await expect(hud.getByTestId("launch-hide-button")).toHaveAttribute("title", /^Hide/);
	await hud.getByTestId("launch-settings-button").click();
	const library = await windowOf(app, "library");
	await library.getByTestId("language").selectOption("es");
	await expect(hud.getByTestId("launch-hide-button")).toHaveAttribute("title", /^Ocultar/);
	await hud.getByTestId("launch-library-button").click();
	await expect(library.getByText("Aún no hay nada")).toBeVisible();
	await hud.getByTestId("launch-settings-button").click();
	await expect(library.getByTestId("language")).toHaveValue("es");
	if (process.env.SHOTS) await hud.screenshot({ path: `${process.env.SHOTS}/bar.png` });
});

test("the X hides the bar, ClipKeep goes on, and opening it again brings the bar back", async () => {
	const bar = () =>
		app.evaluate(({ BrowserWindow }) => {
			const win = BrowserWindow.getAllWindows().find((one) =>
				one.webContents.getURL().includes("hud-overlay"),
			);
			return { visible: win?.isVisible(), minimised: win?.isMinimized() };
		});
	await expect.poll(bar).toEqual({ visible: true, minimised: false });
	await hud.getByTestId("launch-hide-button").click();
	await expect.poll(bar).toEqual({ visible: false, minimised: false });

	// A screenshot needs no bar, and its popup is gone after a few seconds.
	void hud.evaluate(() => window.clipkeep.captureArea("screenshot")).catch(() => undefined);
	const overlay = await windowOf(app, "area-overlay");
	await overlay.getByTestId("area-overlay").waitFor();
	await overlay.mouse.click(300, 300).catch(() => undefined);
	await windowOf(app, "saved-popup");
	const shownAt = Date.now();
	await expect.poll(() => isOpen(app, "saved-popup"), { timeout: 8000 }).toBe(false);
	expect(Date.now() - shownAt).toBeGreaterThan(1500);
	expect(filesIn(libraryIn(home), ".png")).toHaveLength(1);
	expect(await bar()).toEqual({ visible: false, minimised: false });

	// It gives someone who uses the keyboard more time.
	void hud.evaluate(() => window.clipkeep.captureArea("screenshot")).catch(() => undefined);
	const again = await windowOf(app, "area-overlay");
	await expect.poll(() => isPicking(app)).toBe(true);
	await again.mouse.click(300, 300).catch(() => undefined);
	const popup = await windowOf(app, "saved-popup");
	await popup.getByTestId("popup-edit").waitFor();
	await popup.keyboard.press("Tab");
	await popup.waitForTimeout(5000);
	expect(isOpen(app, "saved-popup")).toBe(true);
	await popup.close();

	await app.evaluate(({ app: electronApp }) => electronApp.emit("second-instance"));
	await expect.poll(bar).toEqual({ visible: true, minimised: false });
});

test("closing the bar without its X quits", async () => {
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
