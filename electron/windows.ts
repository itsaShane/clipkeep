import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	app,
	BrowserWindow,
	ipcMain,
	type Point,
	type Rectangle,
	type Size,
	screen,
} from "electron";
import { stayOnTop } from "./clipkeep/windowsApi";
import { besideArea, type Insets, placeHud, wholePixels } from "./hudPosition";
import { say } from "./i18n";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const APP_ROOT = path.join(__dirname, "..");
const VITE_DEV_SERVER_URL = process.env["VITE_DEV_SERVER_URL"];
const RENDERER_DIST = path.join(APP_ROOT, "dist");
const HEADLESS = process.env["HEADLESS"] === "true";

// Asset base URL for renderer (wallpapers, etc.). Packaged: extraResources copies
// public/wallpapers to resources/wallpapers. Unpackaged: <appRoot>/public/.
const ASSET_BASE_DIR = process.defaultApp
	? path.join(__dirname, "..", "public")
	: process.resourcesPath;
const ASSET_BASE_URL_ARG = `--asset-base-url=${pathToFileURL(`${ASSET_BASE_DIR}${path.sep}`).toString()}`;

let hudOverlayWindow: BrowserWindow | null = null;

/** Into the taskbar, or the Dock on a Mac. The bar has a place there only while it is minimised. */
export function minimiseHud(win: BrowserWindow) {
	win.setSkipTaskbar(false);
	win.minimize();
}

ipcMain.on("hud-overlay-hide", () => {
	if (hudOverlayWindow && !hudOverlayWindow.isDestroyed()) {
		minimiseHud(hudOverlayWindow);
	}
});

ipcMain.on("hud-overlay-ignore-mouse-events", (_event, ignore: boolean) => {
	if (hudOverlayWindow && !hudOverlayWindow.isDestroyed()) {
		hudOverlayWindow.setIgnoreMouseEvents(ignore, { forward: true });
	}
});

/** Where the bar belongs: the middle of its window's bottom edge. */
let hudAnchor: Point = { x: 0, y: 0 };
let hudSize: Size = { width: 600, height: 160 };
/** See-through space around the bar, as the renderer lays it out. */
const hudMargins = (side: number): Insets => ({ left: side, top: 24, right: side, bottom: 20 });
let hudBar = hudMargins(12);
let hudDrag: { anchor: Point; cursor: Point } | null = null;

/** While an area is recorded: the area, and where the bar belongs afterwards. */
let hudVisit: { area: Rectangle; home: Point; dragged: boolean } | null = null;

const hudPlaceFile = () => path.join(app.getPath("userData"), "recorder-bar.json");

/** Where the bar was last dragged to. The screen it was on may be gone, which `placeHud` solves. */
function savedHudAnchor(): Point | null {
	try {
		const { x, y } = JSON.parse(fs.readFileSync(hudPlaceFile(), "utf-8"));
		return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
	} catch {
		return null;
	}
}

function saveHudAnchor() {
	try {
		fs.writeFileSync(hudPlaceFile(), JSON.stringify(hudAnchor));
	} catch (error) {
		console.warn("The place of the recorder bar couldn't be saved:", error);
	}
}

/** The part of the screen that the bar is on, or mostly on. */
function hudArea(): Rectangle {
	const { width, height } = hudSize;
	const [x, y] = [hudAnchor.x - width / 2, hudAnchor.y - height].map(wholePixels);
	return screen.getDisplayMatching({ x, y, width, height }).workArea;
}
const hudPlace = () => placeHud(hudAnchor, hudSize, hudBar, hudArea());

function moveHud() {
	if (hudOverlayWindow && !hudOverlayWindow.isDestroyed()) hudOverlayWindow.setBounds(hudPlace());
}

// The bar goes to where it was plus how far the mouse is from where the drag began. Adding up the
// steps the page reports doesn't work: moving the window causes such reports too, and when they are
// off by a bit, as with a display scale of 125%, the bar keeps moving by itself.
ipcMain.on("hud-overlay-drag", (_event, dragging: boolean) => {
	const from = hudDrag?.anchor;
	hudDrag = dragging ? { anchor: hudAnchor, cursor: screen.getCursorScreenPoint() } : null;
	const moved = from && (from.x !== hudAnchor.x || from.y !== hudAnchor.y);
	// A place next to an area is only for that recording.
	if (moved && !hudVisit) saveHudAnchor();
});
ipcMain.on("hud-overlay-dragged", () => {
	if (!hudDrag) return;
	const cursor = screen.getCursorScreenPoint();
	const { workArea } = screen.getDisplayNearestPoint(cursor);
	const wanted = {
		x: hudDrag.anchor.x + cursor.x - hudDrag.cursor.x,
		y: hudDrag.anchor.y + cursor.y - hudDrag.cursor.y,
	};
	const { x, y, width, height } = placeHud(wanted, hudSize, hudBar, workArea);
	const anchor = { x: x + width / 2, y: y + height };
	if (anchor.x === hudAnchor.x && anchor.y === hudAnchor.y) return;
	hudAnchor = anchor;
	if (hudVisit) hudVisit.dragged = true;
	moveHud();
});

function placeBesideArea() {
	if (!hudVisit || hudVisit.dragged) return;
	const { workArea } = screen.getDisplayMatching(hudVisit.area);
	hudAnchor = besideArea(hudVisit.area, hudSize, hudBar, workArea);
}

/** Put the bar next to an area while it is recorded, and with null back where it was. */
export function showHudBeside(area: Rectangle | null) {
	if (area) {
		const now = hudVisit?.area;
		const same = (["x", "y", "width", "height"] as const).every((key) => now?.[key] === area[key]);
		// It may have been dragged since, or be in the middle of that.
		if (same) return;
		hudVisit = { area, home: hudVisit?.home ?? hudAnchor, dragged: false };
		placeBesideArea();
	} else {
		if (!hudVisit) return;
		hudAnchor = hudVisit.home;
		hudVisit = null;
	}
	hudDrag = null;
	moveHud();
}

// Resize the HUD to fit its rendered content. Anchored by its bottom-centre so it
// stays where the user dragged it while only growing/shrinking, which lets the
// vertical tray layout grow tall instead of scrolling inside a fixed window.
ipcMain.on("hud-overlay-set-size", (_event, width: number, height: number, side: number) => {
	if (![width, height, side].every(Number.isFinite)) return;
	// Clamp to the work area of the display the HUD sits on; on a short screen the
	// vertical layout can exceed the display, where the bar's own overflow scroll takes over.
	const workArea = hudArea();
	const next = {
		width: Math.min(workArea.width, Math.max(1, Math.round(width))),
		height: Math.min(workArea.height, Math.max(1, Math.round(height))),
	};
	if (next.width === hudSize.width && next.height === hudSize.height) return;
	hudSize = next;
	hudBar = hudMargins(side);
	placeBesideArea();
	moveHud();
});

/**
 * Frameless transparent HUD overlay, always-on-top, where it was last dragged to, or
 * else centred at the bottom of the primary display. Follows the user across macOS Spaces so it isn't lost on switch.
 */
export function createHudOverlayWindow(): BrowserWindow {
	const primaryDisplay = screen.getPrimaryDisplay();
	const { workArea } = primaryDisplay;

	hudSize = { width: 600, height: 160 };
	hudAnchor = savedHudAnchor() ?? {
		x: workArea.x + workArea.width / 2,
		y: workArea.y + workArea.height - 5,
	};
	hudBar = hudMargins(12);
	hudDrag = null;
	hudVisit = null;

	const win = new BrowserWindow({
		...hudPlace(),
		// Min/max are intentionally loose: the renderer resizes to fit content via
		// "hud-overlay-set-size" (above), needed for the vertical tray to grow taller.
		minWidth: 120,
		minHeight: 80,
		title: "ClipKeep",
		frame: false,
		transparent: true,
		// Fully-transparent ARGB backing. Without this macOS draws the window as a
		// rounded glass panel with a border around the HUD content.
		backgroundColor: "#00000000",
		// Don't let macOS mask the window into a rounded rect; the HUD bar provides
		// its own rounding and the window itself must be invisible.
		roundedCorners: false,
		resizable: false,
		alwaysOnTop: true,
		skipTaskbar: true,
		hasShadow: false,
		show: false, // shown via ready-to-show to avoid black rectangle flash
		webPreferences: {
			preload: path.join(__dirname, "preload.mjs"),
			additionalArguments: [ASSET_BASE_URL_ARG],
			nodeIntegration: false,
			contextIsolation: true,
			spellcheck: false,
			backgroundThrottling: false,
		},
	});
	stayOnTop(win, "hud-overlay");
	win.setIgnoreMouseEvents(true, { forward: true });
	// Leave the recorder bar out of recordings and screenshots.
	win.setContentProtection(true);

	// Follow the user across macOS Spaces, else the HUD stays pinned to the Space
	// it was first opened on.
	if (process.platform === "darwin") {
		win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
	}

	// Show only once painted to avoid the black rectangle flash when a transparent
	// window is shown before its first paint.
	win.once("ready-to-show", () => {
		if (!HEADLESS) win.show();
	});

	win.webContents.on("did-finish-load", () => {
		win?.webContents.send("main-process-message", new Date().toLocaleString());
	});

	hudOverlayWindow = win;

	// A screen that is unplugged or changes size must not take the bar with it.
	screen.on("display-metrics-changed", moveHud);
	screen.on("display-removed", moveHud);
	screen.on("display-added", moveHud);
	// The camera is only on while there is a bar that shows it.
	const tellShown = (shown: boolean) => () => win.webContents.send("clipkeep:bar-shown", shown);
	win.on("show", tellShown(true));
	win.on("restore", tellShown(true));
	win.on("restore", () => {
		win.setSkipTaskbar(true);
		// Windows ignores a new place or size for a minimised window.
		moveHud();
	});
	win.on("hide", tellShown(false));
	win.on("minimize", tellShown(false));
	win.on("closed", () => {
		screen.off("display-metrics-changed", moveHud);
		screen.off("display-removed", moveHud);
		screen.off("display-added", moveHud);
		if (hudOverlayWindow === win) {
			hudOverlayWindow = null;
		}
	});

	if (VITE_DEV_SERVER_URL) {
		win.loadURL(VITE_DEV_SERVER_URL + "?windowType=hud-overlay");
	} else {
		win.loadFile(path.join(RENDERER_DIST, "index.html"), {
			query: { windowType: "hud-overlay" },
		});
	}

	return win;
}

/**
 * Main editor window. Starts maximised with a hidden title bar on macOS; not
 * always-on-top and appears in the taskbar/dock.
 */
export function createEditorWindow(): BrowserWindow {
	const isMac = process.platform === "darwin";

	const win = new BrowserWindow({
		width: 1200,
		height: 800,
		minWidth: 800,
		minHeight: 600,
		...(isMac && {
			titleBarStyle: "hiddenInset",
			trafficLightPosition: { x: 12, y: 12 },
		}),
		transparent: false,
		resizable: true,
		alwaysOnTop: false,
		skipTaskbar: false,
		title: say("editor.windowTitle"),
		backgroundColor: "#09090b",
		show: false, // shown via ready-to-show to avoid white flash on first load
		webPreferences: {
			preload: path.join(__dirname, "preload.mjs"),
			additionalArguments: [ASSET_BASE_URL_ARG],
			nodeIntegration: false,
			contextIsolation: true,
			spellcheck: false,
			webSecurity: false,
			backgroundThrottling: false,
		},
	});

	// The page has a title of its own.
	win.on("page-title-updated", (event) => event.preventDefault());
	win.maximize();

	// Show only once painted to avoid a white flash on cold Vite start.
	win.once("ready-to-show", () => {
		if (!HEADLESS) win.show();
	});

	// Inject dark background before any React paint so the sub-titlebar area never
	// flashes white on a cold Vite load.
	win.webContents.on("dom-ready", () => {
		win.webContents.insertCSS("html, body, #root { background: #09090b !important; }").catch(() => {
			// Best-effort cosmetic; ignore if the page is mid-teardown.
		});
	});

	win.webContents.on("did-finish-load", () => {
		win?.webContents.send("main-process-message", new Date().toLocaleString());
	});

	if (VITE_DEV_SERVER_URL) {
		win.loadURL(VITE_DEV_SERVER_URL + "?windowType=editor");
	} else {
		win.loadFile(path.join(RENDERER_DIST, "index.html"), {
			query: { windowType: "editor" },
		});
	}

	return win;
}

/**
 * Floating source-selector window for picking a screen or window to record.
 * Frameless, transparent, and follows the user across macOS Spaces.
 */
export function createSourceSelectorWindow(): BrowserWindow {
	const { width, height } = screen.getPrimaryDisplay().workAreaSize;

	const win = new BrowserWindow({
		width: 620,
		height: 420,
		minHeight: 350,
		maxHeight: 500,
		x: Math.round((width - 620) / 2),
		y: Math.round((height - 420) / 2),
		frame: false,
		resizable: false,
		alwaysOnTop: true,
		transparent: true,
		backgroundColor: "#00000000",
		webPreferences: {
			preload: path.join(__dirname, "preload.mjs"),
			additionalArguments: [ASSET_BASE_URL_ARG],
			nodeIntegration: false,
			contextIsolation: true,
			spellcheck: false,
		},
	});

	stayOnTop(win, "source-selector");
	// It can still be open when a hotkey starts a recording.
	win.setContentProtection(true);

	// Follow the user across macOS Spaces so the selector appears on the active
	// desktop regardless of where the HUD was opened.
	if (process.platform === "darwin") {
		win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
	}

	if (VITE_DEV_SERVER_URL) {
		win.loadURL(VITE_DEV_SERVER_URL + "?windowType=source-selector");
	} else {
		win.loadFile(path.join(RENDERER_DIST, "index.html"), {
			query: { windowType: "source-selector" },
		});
	}

	return win;
}

/**
 * Centered transparent countdown overlay that sits above the HUD during
 * recording pre-roll.
 */
export function createCountdownOverlayWindow(): BrowserWindow {
	const { workArea } = screen.getPrimaryDisplay();
	const overlayWidth = 420;
	const overlayHeight = 260;

	const win = new BrowserWindow({
		width: overlayWidth,
		height: overlayHeight,
		minWidth: overlayWidth,
		maxWidth: overlayWidth,
		minHeight: overlayHeight,
		maxHeight: overlayHeight,
		x: Math.round(workArea.x + (workArea.width - overlayWidth) / 2),
		y: Math.round(workArea.y + (workArea.height - overlayHeight) / 2),
		frame: false,
		resizable: false,
		alwaysOnTop: true,
		skipTaskbar: true,
		focusable: false,
		transparent: true,
		backgroundColor: "#00000000",
		hasShadow: false,
		show: false,
		webPreferences: {
			preload: path.join(__dirname, "preload.mjs"),
			additionalArguments: [ASSET_BASE_URL_ARG],
			nodeIntegration: false,
			contextIsolation: true,
			spellcheck: false,
			backgroundThrottling: false,
		},
	});

	stayOnTop(win, "countdown-overlay");
	win.setIgnoreMouseEvents(true);

	if (process.platform === "darwin") {
		win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
	}

	if (VITE_DEV_SERVER_URL) {
		win.loadURL(VITE_DEV_SERVER_URL + "?windowType=countdown-overlay");
	} else {
		win.loadFile(path.join(RENDERER_DIST, "index.html"), {
			query: { windowType: "countdown-overlay" },
		});
	}

	return win;
}
