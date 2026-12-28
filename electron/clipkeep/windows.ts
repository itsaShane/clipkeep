import path from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, type Display, screen } from "electron";
import type { LibraryView, Rect } from "../../src/clipkeep/types";
import { wholePixels } from "../hudPosition";
import { say } from "../i18n";
import { stayOnTop } from "./windowsApi";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RENDERER_DIST = path.join(__dirname, "..", "dist");
const VITE_DEV_SERVER_URL = process.env["VITE_DEV_SERVER_URL"];
const HEADLESS = process.env["HEADLESS"] === "true";

const webPreferences: Electron.WebPreferences = {
	preload: path.join(__dirname, "preload.mjs"),
	nodeIntegration: false,
	contextIsolation: true,
	spellcheck: false,
};

function load(win: BrowserWindow, windowType: string, view?: LibraryView) {
	const query = { windowType, ...(view && { view }) };
	if (VITE_DEV_SERVER_URL) {
		void win.loadURL(`${VITE_DEV_SERVER_URL}?${new URLSearchParams(query)}`);
	} else {
		void win.loadFile(path.join(RENDERER_DIST, "index.html"), { query });
	}
}

/** Full-screen area picker for one display, hidden until it has drawn a still of that display. */
export function createAreaOverlay(display: Display): BrowserWindow {
	const win = new BrowserWindow({
		...display.bounds,
		frame: false,
		resizable: false,
		movable: false,
		minimizable: false,
		maximizable: false,
		fullscreenable: false,
		skipTaskbar: true,
		hasShadow: false,
		roundedCorners: false,
		// Otherwise Windows zooms it in when it opens, which makes the whole screen seem to jump.
		thickFrame: false,
		enableLargerThanScreen: true,
		alwaysOnTop: true,
		backgroundColor: "#000000",
		show: false,
		// It has to draw while it is hidden.
		webPreferences: { ...webPreferences, backgroundThrottling: false },
	});
	win.setAlwaysOnTop(true, "screen-saver");
	if (process.platform === "darwin") {
		win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
	}
	win.setBounds(display.bounds);
	// Choosing an area for a screenshot must not show up in a recording that is running.
	win.setContentProtection(true);
	load(win, "area-overlay");
	return win;
}

const FRAME_THICKNESS = 3;

/** Click-through outline drawn just outside the area being recorded. */
export function createRegionFrame(display: Display, region: Rect): BrowserWindow {
	const win = new BrowserWindow({
		x: wholePixels(display.bounds.x + region.x - FRAME_THICKNESS),
		y: wholePixels(display.bounds.y + region.y - FRAME_THICKNESS),
		width: Math.round(region.width + FRAME_THICKNESS * 2),
		height: Math.round(region.height + FRAME_THICKNESS * 2),
		frame: false,
		transparent: true,
		backgroundColor: "#00000000",
		resizable: false,
		focusable: false,
		skipTaskbar: true,
		hasShadow: false,
		roundedCorners: false,
		enableLargerThanScreen: true,
		alwaysOnTop: true,
		show: false,
		webPreferences: {
			nodeIntegration: false,
			contextIsolation: true,
			javascript: false,
			spellcheck: false,
		},
	});
	win.setAlwaysOnTop(true, "screen-saver");
	win.setIgnoreMouseEvents(true);
	win.setContentProtection(true);
	if (process.platform === "linux") {
		// Without a compositor a transparent window is black, which would cover the area itself.
		const { width, height } = win.getBounds();
		const t = FRAME_THICKNESS;
		win.setShape([
			{ x: 0, y: 0, width, height: t },
			{ x: 0, y: height - t, width, height: t },
			{ x: 0, y: 0, width: t, height },
			{ x: width - t, y: 0, width: t, height },
		]);
	}
	const html = `<body style="margin:0;height:100vh;box-sizing:border-box;border:${FRAME_THICKNESS}px solid #ef4444;background:transparent"></body>`;
	void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
	win.once("ready-to-show", () => {
		if (!HEADLESS && !win.isDestroyed()) win.showInactive();
	});
	return win;
}

const POPUP = { width: 380, height: 316, margin: 16, driveRow: 44 };

export function createSavedPopup(hasDrive: boolean): BrowserWindow {
	const height = POPUP.height + (hasDrive ? POPUP.driveRow : 0);
	const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
	const win = new BrowserWindow({
		width: POPUP.width,
		height,
		x: workArea.x + workArea.width - POPUP.width - POPUP.margin,
		y: workArea.y + workArea.height - height - POPUP.margin,
		frame: false,
		resizable: false,
		maximizable: false,
		fullscreenable: false,
		skipTaskbar: true,
		alwaysOnTop: true,
		backgroundColor: "#111318",
		show: false,
		webPreferences,
	});
	stayOnTop(win, "saved-popup");
	// Keep it out of a recording that starts while it is still on screen.
	win.setContentProtection(true);
	win.once("ready-to-show", () => {
		// Appear without taking focus from whatever the person is typing in.
		if (!HEADLESS && !win.isDestroyed()) win.showInactive();
	});
	load(win, "saved-popup");
	return win;
}

function createAppWindow(
	windowType: string,
	title: string,
	width: number,
	height: number,
	view?: LibraryView,
) {
	const win = new BrowserWindow({
		width,
		height,
		minWidth: 720,
		minHeight: 520,
		title,
		backgroundColor: "#111318",
		show: false,
		webPreferences,
	});
	win.on("page-title-updated", (event) => event.preventDefault());
	win.once("ready-to-show", () => {
		if (!HEADLESS && !win.isDestroyed()) win.show();
	});
	load(win, windowType, view);
	return win;
}

export const createLibraryWindow = (view: LibraryView) =>
	createAppWindow("library", say("library.windowTitle"), 1080, 740, view);

export const createAnnotateWindow = (name: string) =>
	createAppWindow("annotate", `${name} - ClipKeep`, 1320, 820);
