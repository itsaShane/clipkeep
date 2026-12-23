import { execFileSync } from "node:child_process";
import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { endApp, launchApp, makeHome, windowOf } from "./launch";

/** The recorder bar goes where it is dragged, and nowhere else. */
let home: string;
let app: ElectronApplication;
let hud: Page;

test.beforeAll(async () => {
	home = makeHome();
	await start();
});
test.afterAll(() => endApp(app, home));

async function start() {
	({ app, hud } = await launchApp(home));
	await expect(hud.getByTestId("hud-drag-handle")).toBeVisible();
	await hud.waitForTimeout(500);
	// A test's mouse isn't the computer's, so the main process gets told where this one is.
	await app.evaluate(({ screen }) => {
		screen.getCursorScreenPoint = () => (globalThis as never as { mouse: Electron.Point }).mouse;
	});
}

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

/** Where the bar itself is on the screen, without the see-through space around it. */
async function barOnScreen() {
	const { x, y } = await windowBounds();
	const bar = await hud
		.getByTestId("hud-drag-handle")
		.locator("..")
		.evaluate((element) => element.getBoundingClientRect().toJSON());
	return { left: x + bar.left, right: x + bar.right, top: y + bar.top, bottom: y + bar.bottom };
}
async function dragBar(byX: number, byY: number) {
	const handle = await hud.getByTestId("hud-drag-handle").boundingBox();
	if (!handle) throw new Error("no handle");
	await mouseAt(500, 600);
	await hud.mouse.move(handle.x + 5, handle.y + 5);
	await hud.mouse.down();
	await moveTo(500 + byX, 600 + byY);
	await hud.mouse.up();
	await hud.waitForTimeout(100);
}

test("sits below the area while it is recorded, then goes back", async () => {
	// Tall, and in the middle of what is going to be recorded.
	await hud.getByTestId("launch-tray-layout-button").click();
	await dragBar(-500, -100);
	await hud.waitForTimeout(300);
	const before = await windowBounds();

	const record = async () => {
		await hud.getByTestId("launch-record-area-button").click();
		const overlay = await windowOf(app, "area-overlay");
		await overlay.getByTestId("area-overlay").waitFor();
		await overlay.mouse.move(420, 200);
		await overlay.mouse.down();
		await overlay.mouse.move(700, 400, { steps: 4 });
		await overlay.mouse.move(900, 500, { steps: 4 });
		// Letting go closes the window, sometimes before Playwright hears back from it.
		await overlay.mouse.up().catch(() => undefined);
		await expect(hud.getByTestId("launch-record-button")).toContainText("00:0", {
			timeout: 15_000,
		});
		await hud.waitForTimeout(500);
	};
	const stop = async () => {
		await hud.getByTestId("launch-record-button").click();
		await expect(hud.getByTestId("launch-record-area-button")).toBeVisible({ timeout: 15_000 });
		await hud.waitForTimeout(300);
	};

	await record();
	const during = await barOnScreen();
	expect(during.top).toBeGreaterThanOrEqual(505);
	expect(during.top).toBeLessThanOrEqual(515);
	expect(Math.abs((during.left + during.right) / 2 - 660)).toBeLessThanOrEqual(2);
	expect(during.bottom - during.top).toBeLessThan(70);
	if (process.env.SHOTS) {
		execFileSync("import", ["-window", "root", path.join(process.env.SHOTS, "bar-beside.png")]);
	}
	await stop();
	expect(await windowBounds()).toEqual(before);

	// Dragged during a recording, it stays there for that recording only.
	await record();
	await dragBar(-200, 150);
	const moved = await barOnScreen();
	expect(Math.round(moved.left - during.left)).toBe(-200);
	expect(Math.round(moved.top - during.top)).toBe(150);
	await stop();
	expect(await windowBounds()).toEqual(before);
});

test("is where it was after a restart", async () => {
	const before = await windowBounds();
	await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined);
	await start();
	await hud.waitForTimeout(300);
	expect(await windowBounds()).toEqual(before);
});
