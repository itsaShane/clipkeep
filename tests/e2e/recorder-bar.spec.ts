import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { endApp, launchApp, makeHome } from "./launch";

/** The recorder bar goes where it is dragged, and nowhere else. */
let home: string;
let app: ElectronApplication;
let hud: Page;

test.beforeAll(async () => {
	home = makeHome();
	({ app, hud } = await launchApp(home));
	await expect(hud.getByTestId("hud-drag-handle")).toBeVisible();
	await hud.waitForTimeout(500);
	// A test's mouse isn't the computer's, so the main process gets told where this one is.
	await app.evaluate(({ screen }) => {
		screen.getCursorScreenPoint = () => (globalThis as never as { mouse: Electron.Point }).mouse;
	});
});
test.afterAll(() => endApp(app, home));

const windowBounds = () =>
	app.evaluate(({ BrowserWindow }) => {
		const win = BrowserWindow.getAllWindows().find((one) =>
			one.webContents.getURL().includes("hud-overlay"),
		);
		if (!win) throw new Error("no bar");
		return win.getBounds();
	});
const mouseAt = (x: number, y: number) =>
	app.evaluate(
		(_electron, mouse) => {
			Object.assign(globalThis, { mouse });
		},
		{ x, y },
	);
/** The page hears of more mouse moves than there are, because moving the window causes some too. */
const moveTo = async (x: number, y: number) => {
	await mouseAt(x, y);
	for (const wobble of [1, 2]) await hud.mouse.move(20 + wobble * 7, 30 + wobble * 5);
	await hud.waitForTimeout(80);
};

test("follows the mouse exactly, then stays put", async () => {
	const start = await windowBounds();
	const handle = await hud.getByTestId("hud-drag-handle").boundingBox();
	if (!handle) throw new Error("no handle");
	await mouseAt(500, 600);
	await hud.mouse.move(handle.x + 5, handle.y + 5);
	await hud.mouse.down();
	await moveTo(460, 400);
	expect(await windowBounds()).toEqual({ ...start, x: start.x - 40, y: start.y - 200 });
	await moveTo(460, 400);
	expect(await windowBounds()).toEqual({ ...start, x: start.x - 40, y: start.y - 200 });
	await hud.mouse.up();
	await moveTo(100, 100);
	expect(await windowBounds()).toEqual({ ...start, x: start.x - 40, y: start.y - 200 });
});

test("stops at the edges of the screen", async () => {
	const area = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
	for (const [x, y] of [
		[-3000, -3000],
		[5000, 5000],
	]) {
		const handle = await hud.getByTestId("hud-drag-handle").boundingBox();
		if (!handle) throw new Error("no handle");
		await mouseAt(500, 600);
		await hud.mouse.move(handle.x + 5, handle.y + 5);
		await hud.mouse.down();
		await moveTo(x, y);
		await hud.mouse.up();
		const shown = await windowBounds();
		const inside = await hud
			.getByTestId("hud-drag-handle")
			.locator("..")
			.evaluate((bar) => bar.getBoundingClientRect().toJSON());
		expect(shown.x + inside.left).toBeGreaterThanOrEqual(area.x - 2);
		expect(shown.y + inside.top).toBeGreaterThanOrEqual(area.y - 2);
		expect(shown.x + inside.right).toBeLessThanOrEqual(area.x + area.width + 2);
		expect(shown.y + inside.bottom).toBeLessThanOrEqual(area.y + area.height + 2);
	}
});
