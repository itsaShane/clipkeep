// First, so that it also sees errors from everything loaded after it.
import "./clipkeep/log";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	app,
	BrowserWindow,
	dialog,
	ipcMain,
	Menu,
	nativeImage,
	session,
	systemPreferences,
	Tray,
} from "electron";
import { ShortcutBinding } from "../src/lib/shortcuts";
import {
	languageChanged,
	listenToBrowsers,
	onRecordingStateChanged,
	openLibrary,
	recorderLost,
	registerClipKeep,
	runCapture,
} from "./clipkeep";
// Next, so that it also guards every request answered below.
import { guardRequests } from "./clipkeep/guard";
import { log, openLog, startLogSession } from "./clipkeep/log";
import { getSettings } from "./clipkeep/settings";
import { forgetInstall } from "./clipkeep/updates";
import {
	loadAndRegisterGlobalShortcut,
	registerOpenAppShortcut,
	unregisterAllGlobalShortcuts,
} from "./globalShortcut";
import { mainT, say, setMainLocale } from "./i18n";
import {
	adoptFinishedRecording,
	getSelectedDesktopSource,
	getStoredRecording,
	loadRecordingForEditor,
	mayReadFile,
	registerIpcHandlers,
	selectCaptureSource,
} from "./ipc/handlers";
import {
	createCountdownOverlayWindow,
	createEditorWindow,
	createHudOverlayWindow,
	createSourceSelectorWindow,
	minimiseHud,
} from "./windows";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Nothing leaves this computer. (There are two exceptions, both only when the person allows them:
// looking for updates, in clipkeep/release.ts, and uploading to their own Google Drive, in
// clipkeep/google.ts. Neither goes through Chromium.) Chromium itself, not only our pages, can go online: it asks Google
// for a spelling dictionary while the first session is being created, before any code below runs.
// Refusing every address here, and ignoring proxies, stops that too.
app.commandLine.appendSwitch(
	"host-resolver-rules",
	process.env.VITE_DEV_SERVER_URL
		? "MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"
		: "MAP * ~NOTFOUND",
);
app.commandLine.appendSwitch("no-proxy-server");

// Use Screen & System Audio Recording permissions instead of the CoreAudio Tap API on macOS.
// Tap needs NSAudioCaptureUsageDescription in the parent app's Info.plist, which breaks when
// running from a terminal/IDE during dev.
if (process.platform === "darwin") {
	app.commandLine.appendSwitch("disable-features", "MacCatapLoopbackAudioForScreenShare");
}

// Wayland support for screen capture and window management on Wayland compositors.
if (process.platform === "linux") {
	const isWayland =
		process.env.XDG_SESSION_TYPE === "wayland" || process.env.WAYLAND_DISPLAY !== undefined;
	if (isWayland) {
		app.commandLine.appendSwitch("ozone-platform", "wayland");
		// Enable WebRTCPipeWireCapturer for screen capture on Wayland
		app.commandLine.appendSwitch("enable-features", "WaylandWindowDrag,WebRTCPipeWireCapturer");
	}
}

export const RECORDINGS_DIR = path.join(app.getPath("userData"), "recordings");

async function ensureRecordingsDir() {
	try {
		await fs.mkdir(RECORDINGS_DIR, { recursive: true });
		console.log("RECORDINGS_DIR:", RECORDINGS_DIR);
		console.log("User Data Path:", app.getPath("userData"));
	} catch (error) {
		console.error("Failed to create recordings directory:", error);
	}
}

// The built directory structure
//
// ├─┬─┬ dist
// │ │ └── index.html
// │ │
// │ ├─┬ dist-electron
// │ │ ├── main.js
// │ │ └── preload.mjs
// │
process.env.APP_ROOT = path.join(__dirname, "..");

// Use ['ENV_NAME'] avoid vite:define plugin - Vite@2.x
export const VITE_DEV_SERVER_URL = process.env["VITE_DEV_SERVER_URL"];
export const MAIN_DIST = path.join(process.env.APP_ROOT, "dist-electron");
export const RENDERER_DIST = path.join(process.env.APP_ROOT, "dist");

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL
	? path.join(process.env.APP_ROOT, "public")
	: RENDERER_DIST;

// Window references. The recorder bar lives for the whole session (hotkeys need it);
// the editor is opened and closed on demand.
let hudWindow: BrowserWindow | null = null;
let editorWindow: BrowserWindow | null = null;
/** What to do with a bar that is only there to show a recording. */
let putAwayAfterRecording: "hide" | "minimise" | null = null;
let sourceSelectorWindow: BrowserWindow | null = null;
let countdownOverlayWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let selectedSourceName = "";
const isMac = process.platform === "darwin";
const trayIconSize = isMac ? 16 : 24;

// Tray Icons
const defaultTrayIcon = getTrayIcon("clipkeep.png", trayIconSize);
const recordingTrayIcon = getTrayIcon("rec-button.png", trayIconSize);

let finishWithoutRecorder: (wasRecording: boolean) => Promise<void> = async () => undefined;

function createWindow() {
	const win = createHudOverlayWindow();
	const createdAt = Date.now();
	hudWindow = win;
	// Closing it from the taskbar means the app, which has no other window there. On a Mac it doesn't.
	win.on("close", (event) => {
		if (isQuitting) {
			// "Keep editing" calls off quitting, and the bar would be gone already.
			if (editorWillAsk()) event.preventDefault();
			return;
		}
		event.preventDefault();
		if (isMac) win.hide();
		// Not from in here: refusing to close a window calls off quitting as well.
		else setImmediate(() => app.quit());
	});
	win.on("closed", () => {
		if (hudWindow !== win) return;
		hudWindow = null;
		if (isQuitting) return;
		countdownOverlayWindow?.destroy();
		void recorderLost(finishWithoutRecorder);
	});
	// A crashed bar is an empty window that no longer does anything, so put a new one in its place.
	win.webContents.on("render-process-gone", () => {
		setImmediate(() => {
			if (win.isDestroyed()) return;
			const wasVisible = win.isVisible();
			win.destroy();
			// One that crashes straight away would do so for ever.
			if (wasVisible && !isQuitting && Date.now() - createdAt > 5000) createWindow();
		});
	});
	return win;
}

/** The bar goes back to being hidden or minimised, if it only came for a recording. */
function putRecorderAway() {
	const how = putAwayAfterRecording;
	putAwayAfterRecording = null;
	if (!how || !hudWindow || hudWindow.isDestroyed() || hudWindow.isMinimized()) return;
	if (how === "hide") hudWindow.hide();
	else minimiseHud(hudWindow);
}

function bringRecorderBack() {
	// Its window may still be closing.
	setTimeout(() => {
		if (!hudWindow || hudWindow.isDestroyed()) createWindow();
	}, 200);
}

function showMainWindow() {
	putAwayAfterRecording = null;
	if (hudWindow && !hudWindow.isDestroyed()) {
		if (hudWindow.isMinimized()) {
			hudWindow.restore();
		}
		hudWindow.show();
		hudWindow.focus();
		return;
	}

	createWindow();
}

/** The recorder bar, ready to receive commands and visible so there is a timer to look at. */
async function getRecorder(): Promise<BrowserWindow> {
	const win = hudWindow && !hudWindow.isDestroyed() ? hudWindow : createWindow();
	if (win.webContents.isLoading()) {
		await new Promise<void>((resolve) => {
			win.webContents.once("did-finish-load", () => setTimeout(resolve, 300));
		});
	}
	if (process.env["HEADLESS"] !== "true" && (!win.isVisible() || win.isMinimized())) {
		putAwayAfterRecording = win.isMinimized() ? "minimise" : "hide";
		if (win.isMinimized()) win.restore();
		win.showInactive();
	}
	return win;
}

function activeAppWindow() {
	return editorWindow && !editorWindow.isDestroyed() ? editorWindow : hudWindow;
}

function isEditorWindow(window: BrowserWindow) {
	return window.webContents.getURL().includes("windowType=editor");
}

function sendEditorMenuAction(
	channel: "menu-load-project" | "menu-save-project" | "menu-save-project-as" | "menu-new-project",
) {
	const focused = BrowserWindow.getFocusedWindow();
	const isSaving = channel === "menu-save-project" || channel === "menu-save-project-as";
	// Saving is about the window in front. From any other window there is no project to save.
	if (isSaving && focused && !isEditorWindow(focused)) return;

	if (editorWindow && !editorWindow.isDestroyed()) {
		// The open editor asks about unsaved edits itself before it loads something else.
		if (editorWindow.isMinimized()) editorWindow.restore();
		editorWindow.focus();
		editorWindow.webContents.send(channel);
		return;
	}
	if (isSaving) return;

	createEditorWindowWrapper();
	const created = editorWindow;
	created?.webContents.once("did-finish-load", () => {
		if (!created.isDestroyed()) created.webContents.send(channel);
	});
}

function setupApplicationMenu() {
	const isMac = process.platform === "darwin";
	const template: Electron.MenuItemConstructorOptions[] = [];

	if (isMac) {
		template.push({
			label: app.name,
			submenu: [
				{
					role: "about",
					label: mainT("common", "actions.about") || "About ClipKeep",
				},
				{ type: "separator" },
				{
					role: "services",
					label: mainT("common", "actions.services") || "Services",
				},
				{ type: "separator" },
				{
					role: "hide",
					label: mainT("common", "actions.hide") || "Hide ClipKeep",
				},
				{
					role: "hideOthers",
					label: mainT("common", "actions.hideOthers") || "Hide Others",
				},
				{
					role: "unhide",
					label: mainT("common", "actions.unhide") || "Show All",
				},
				{ type: "separator" },
				{ role: "quit", label: mainT("common", "actions.quit") || "Quit" },
			],
		});
	}

	template.push(
		{
			label: mainT("common", "actions.file") || "File",
			submenu: [
				{
					label: mainT("dialogs", "unsavedChanges.newProject") || "New Project",
					accelerator: "CmdOrCtrl+N",
					click: () => sendEditorMenuAction("menu-new-project"),
				},
				{ type: "separator" as const },
				{
					label: mainT("dialogs", "unsavedChanges.loadProject") || "Load Project…",
					accelerator: "CmdOrCtrl+O",
					click: () => sendEditorMenuAction("menu-load-project"),
				},
				{
					label: mainT("dialogs", "unsavedChanges.saveProject") || "Save Project…",
					accelerator: "CmdOrCtrl+S",
					click: () => sendEditorMenuAction("menu-save-project"),
				},
				{
					label: mainT("dialogs", "unsavedChanges.saveProjectAs") || "Save Project As…",
					accelerator: "CmdOrCtrl+Shift+S",
					click: () => sendEditorMenuAction("menu-save-project-as"),
				},
				...(isMac
					? []
					: [
							{ type: "separator" as const },
							{
								role: "quit" as const,
								label: mainT("common", "actions.quit") || "Quit",
							},
						]),
			],
		},
		{
			label: mainT("common", "actions.edit") || "Edit",
			submenu: [
				{ role: "undo", label: mainT("common", "actions.undo") || "Undo" },
				{ role: "redo", label: mainT("common", "actions.redo") || "Redo" },
				{ type: "separator" },
				{ role: "cut", label: mainT("common", "actions.cut") || "Cut" },
				{ role: "copy", label: mainT("common", "actions.copy") || "Copy" },
				{ role: "paste", label: mainT("common", "actions.paste") || "Paste" },
				{
					role: "selectAll",
					label: mainT("common", "actions.selectAll") || "Select All",
				},
			],
		},
		{
			label: mainT("common", "actions.view") || "View",
			submenu: [
				// Reloading throws away unsaved edits and stops a recording, so it is for developers only.
				...(app.isPackaged
					? []
					: [
							{
								role: "reload" as const,
								label: mainT("common", "actions.reload") || "Reload",
							},
							{
								role: "forceReload" as const,
								label: mainT("common", "actions.forceReload") || "Force Reload",
							},
							{
								role: "toggleDevTools" as const,
								label: mainT("common", "actions.toggleDevTools") || "Toggle Developer Tools",
							},
							{ type: "separator" as const },
						]),
				{
					role: "resetZoom",
					label: mainT("common", "actions.actualSize") || "Actual Size",
				},
				{
					role: "zoomIn",
					label: mainT("common", "actions.zoomIn") || "Zoom In",
				},
				{
					role: "zoomOut",
					label: mainT("common", "actions.zoomOut") || "Zoom Out",
				},
				{ type: "separator" },
				{
					role: "togglefullscreen",
					label: mainT("common", "actions.toggleFullScreen") || "Toggle Full Screen",
				},
			],
		},
		{
			label: mainT("common", "actions.window") || "Window",
			submenu: isMac
				? [
						{
							role: "minimize",
							label: mainT("common", "actions.minimize") || "Minimize",
						},
						{ role: "zoom", label: say("tray.zoomWindow") },
						{ type: "separator" },
						{ role: "front", label: say("tray.bringToFront") },
					]
				: [
						{
							role: "minimize",
							label: mainT("common", "actions.minimize") || "Minimize",
						},
						{
							role: "close",
							label: mainT("common", "actions.close") || "Close",
						},
					],
		},
	);

	const menu = Menu.buildFromTemplate(template);
	Menu.setApplicationMenu(menu);
}

function createTray() {
	tray = new Tray(defaultTrayIcon);
	tray.on("click", () => {
		showMainWindow();
	});
	tray.on("double-click", () => {
		showMainWindow();
	});
}

function getTrayIcon(filename: string, size: number) {
	return nativeImage
		.createFromPath(path.join(process.env.VITE_PUBLIC || RENDERER_DIST, filename))
		.resize({
			width: size,
			height: size,
			quality: "best",
		});
}

let trayShowsRecording = false;

function updateTrayMenu(recording: boolean = false) {
	trayShowsRecording = recording;
	if (!tray) return;
	const trayIcon = recording ? recordingTrayIcon : defaultTrayIcon;
	const trayToolTip = recording
		? mainT("common", "actions.recordingStatus", {
				source: selectedSourceName,
			}) || `Recording: ${selectedSourceName}`
		: "ClipKeep";
	const menuTemplate: Electron.MenuItemConstructorOptions[] = recording
		? [
				{
					label: mainT("common", "actions.stopRecording") || "Stop Recording",
					click: () => {
						if (hudWindow && !hudWindow.isDestroyed()) {
							hudWindow.webContents.send("stop-recording-from-tray");
						}
					},
				},
			]
		: [
				{ label: say("tray.recordArea"), click: () => runCapture("recordArea") },
				{ label: say("tray.recordScreen"), click: () => runCapture("recordScreen") },
				{ label: say("tray.screenshotArea"), click: () => runCapture("screenshotArea") },
				{ label: say("tray.screenshotScreen"), click: () => runCapture("screenshotScreen") },
				{ type: "separator" },
				{ label: say("library.title"), click: () => openLibrary("captures") },
				{ label: say("library.settings"), click: () => openLibrary("settings") },
				{ label: say("tray.openLog"), click: () => void openLog() },
				{
					label: say("tray.showBar"),
					click: () => {
						showMainWindow();
					},
				},
				{
					label: mainT("common", "actions.quit") || "Quit",
					click: () => {
						app.quit();
					},
				},
			];
	tray.setImage(trayIcon);
	tray.setToolTip(trayToolTip);
	tray.setContextMenu(Menu.buildFromTemplate(menuTemplate));
}

let editorHasUnsavedChanges = false;
let isForceClosing = false;
let isCloseConfirmInFlight = false;

ipcMain.on("set-has-unsaved-changes", (_, hasChanges: boolean) => {
	editorHasUnsavedChanges = hasChanges;
});

function forceCloseEditorWindow(windowToClose: BrowserWindow | null) {
	if (!windowToClose || windowToClose.isDestroyed()) return;

	isForceClosing = true;
	setImmediate(() => {
		try {
			if (!windowToClose.isDestroyed()) {
				windowToClose.close();
			}
		} finally {
			isForceClosing = false;
		}
	});
}

function closeEditorNow() {
	if (!editorWindow) return;
	quitWhenEditorCloses = false;
	isForceClosing = true;
	editorWindow.close();
	isForceClosing = false;
	editorWindow = null;
	editorHasUnsavedChanges = false;
}

/** The editor holds one video at a time. False when the person wants to keep what is open. */
async function mayReplaceEditor(): Promise<boolean> {
	if (!editorWindow || editorWindow.isDestroyed() || !editorHasUnsavedChanges) return true;
	const { response } = await dialog.showMessageBox(editorWindow, {
		type: "question",
		message: say("editor.replace"),
		detail: say("editor.replaceHint"),
		buttons: [say("annotate.keepEditing"), say("editor.discardAndOpen")],
		defaultId: 0,
		cancelId: 0,
	});
	if (response === 0) editorWindow?.focus();
	return response !== 0;
}

/** Open a finished recording in the editor, checking first if that would lose work. */
async function openInEditor(videoPath: string): Promise<boolean> {
	if (!(await mayReplaceEditor())) return false;
	await loadRecordingForEditor(videoPath);
	createEditorWindowWrapper();
	return true;
}

/** Close the editor and go back to the recorder bar, once any unsaved edits are dealt with. */
let showRecorderWhenEditorCloses = false;
/** True while quitting is closing the windows. The editor's question interrupts that. */
let isQuitting = false;
let quitWhenEditorCloses = false;
/** Whether closing the editor now brings up the question about unsaved edits. */
let editorWillAsk = () => false;
function switchToRecorder() {
	if (editorWindow && !editorWindow.isDestroyed() && editorHasUnsavedChanges) {
		showRecorderWhenEditorCloses = true;
		editorWindow.close();
		return;
	}
	closeEditorNow();
	showMainWindow();
}

function createEditorWindowWrapper() {
	closeEditorNow();
	putRecorderAway();
	// A minimised bar stays in the taskbar.
	const restoreHud = Boolean(
		hudWindow && !hudWindow.isDestroyed() && hudWindow.isVisible() && !hudWindow.isMinimized(),
	);
	if (restoreHud) hudWindow?.hide();

	const win = createEditorWindow();
	editorWindow = win;
	editorHasUnsavedChanges = false;
	isCloseConfirmInFlight = false;
	showRecorderWhenEditorCloses = false;
	quitWhenEditorCloses = false;
	win.on("closed", () => {
		if (editorWindow === win) {
			editorWindow = null;
			editorHasUnsavedChanges = false;
			isCloseConfirmInFlight = false;
			if (quitWhenEditorCloses) app.quit();
			else if (showRecorderWhenEditorCloses) showMainWindow();
			else if (restoreHud && hudWindow && !hudWindow.isDestroyed()) hudWindow.showInactive();
		}
	});
	let crashed = false;
	let responding = true;
	win.on("unresponsive", () => {
		responding = false;
	});
	win.on("responsive", () => {
		responding = true;
	});
	win.webContents.on("render-process-gone", () => {
		crashed = true;
	});
	win.webContents.on("did-finish-load", () => {
		crashed = false;
		responding = true;
		isCloseConfirmInFlight = false;
	});

	// A crashed editor has nothing left to save, so let it be closed.
	editorWillAsk = () =>
		!win.isDestroyed() && !isForceClosing && editorHasUnsavedChanges && !crashed;
	const keepEditing = () => {
		forgetInstall();
		showRecorderWhenEditorCloses = false;
		quitWhenEditorCloses = false;
	};
	win.on("close", (event) => {
		if (!editorWillAsk()) return;

		event.preventDefault();
		if (isQuitting) quitWhenEditorCloses = true;
		// Still asking. A second click on the close button is not an answer.
		if (isCloseConfirmInFlight) return;
		isCloseConfirmInFlight = true;
		if (responding) {
			// Ask renderer to show the in-app close dialog.
			win.webContents.send("request-close-confirm");
			return;
		}
		void dialog
			.showMessageBox({
				type: "question",
				message: say("editor.stuck"),
				detail: say("editor.stuckHint"),
				buttons: [say("editor.wait"), say("annotate.closeAnyway")],
				defaultId: 0,
				cancelId: 0,
			})
			.then(({ response }) => {
				isCloseConfirmInFlight = false;
				if (response === 0) keepEditing();
				else if (!win.isDestroyed()) win.destroy();
			});
	});
	// These belong to this window, so an unanswered question goes away with it.
	win.webContents.ipc.on(
		"close-confirm-response",
		(_event, choice: "save" | "discard" | "cancel") => {
			if (!isCloseConfirmInFlight) return;
			isCloseConfirmInFlight = false;
			// Save first, then close when the renderer reports done.
			if (choice === "save") win.webContents.send("request-save-before-close");
			else if (choice === "discard") forceCloseEditorWindow(win);
			else keepEditing();
		},
	);
	win.webContents.ipc.on("save-before-close-done", (_event, shouldClose: boolean) => {
		if (shouldClose) forceCloseEditorWindow(win);
		else keepEditing();
	});
}

function createSourceSelectorWindowWrapper() {
	sourceSelectorWindow = createSourceSelectorWindow();
	sourceSelectorWindow.on("closed", () => {
		sourceSelectorWindow = null;
	});
	return sourceSelectorWindow;
}

function createCountdownOverlayWindowWrapper() {
	if (countdownOverlayWindow && !countdownOverlayWindow.isDestroyed()) {
		return countdownOverlayWindow;
	}

	countdownOverlayWindow = createCountdownOverlayWindow();
	countdownOverlayWindow.on("closed", () => {
		countdownOverlayWindow = null;
	});
	return countdownOverlayWindow;
}

// Stay in the tray when every window is closed, so the capture hotkeys keep working.
// Quit is in the tray menu.
app.on("window-all-closed", () => undefined);

// Opening the app again brings back the copy that is already running.
const isOnlyCopy = app.requestSingleInstanceLock();
if (isOnlyCopy) {
	startLogSession();
} else {
	app.quit();
}
app.on("second-instance", () => showMainWindow());

app.on("activate", () => {
	// On macOS, re-open a window when the dock icon is clicked and none are open.
	const hasVisibleWindow = BrowserWindow.getAllWindows().some((window) => {
		if (window.isDestroyed() || !window.isVisible()) {
			return false;
		}

		const url = window.webContents.getURL();
		const isCountdownOverlayWindow = url.includes("windowType=countdown-overlay");
		return !isCountdownOverlayWindow;
	});
	if (!hasVisibleWindow) {
		showMainWindow();
	}
});

app.on("will-quit", () => {
	unregisterAllGlobalShortcuts();
});

app.whenReady().then(async () => {
	// Quitting takes a moment. Without this a second copy would still try to take the hotkeys.
	if (!isOnlyCopy) return;

	// Force "regular" activation policy so the Dock icon appears. The HUD overlay
	// (transparent, frameless, skipTaskbar) is the first window, and AppKit would
	// otherwise classify us as an accessory app.
	if (process.platform === "darwin") {
		app.dock?.show();
	}

	// A second guard for our own pages: refuse every web request they could make, and other files.
	session.defaultSession.setSpellCheckerEnabled(false);
	// Windows shows notifications only from an app it can match with its Start menu entry.
	app.setAppUserModelId("com.clipkeep.app");
	guardRequests(session.defaultSession, mayReadFile);

	session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
		const allowed = [
			"media",
			"audioCapture",
			"microphone",
			"videoCapture",
			"camera",
			"screen",
			"display-capture",
		];
		return allowed.includes(permission);
	});

	session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
		const allowed = [
			"media",
			"audioCapture",
			"microphone",
			"videoCapture",
			"camera",
			"screen",
			"display-capture",
		];
		callback(allowed.includes(permission));
	});

	session.defaultSession.setDisplayMediaRequestHandler(
		(request, callback) => {
			const source = getSelectedDesktopSource();
			if (!request.videoRequested || !source) {
				callback({});
				return;
			}

			callback({
				video: source,
				...(request.audioRequested && process.platform === "win32" ? { audio: "loopback" } : {}),
			});
		},
		{ useSystemPicker: false },
	);

	// Request mic permission now. Screen Recording is requested lazily from the
	// source-picker action so its prompt isn't hidden behind the selector window.
	if (process.platform === "darwin") {
		const micStatus = systemPreferences.getMediaAccessStatus("microphone");
		if (micStatus !== "granted") {
			await systemPreferences.askForMediaAccess("microphone");
		}
	}

	ipcMain.handle("set-locale", (_, locale: string) => {
		// Every window passes it on when it opens.
		if (!setMainLocale(locale)) return;
		log("INFO", "app", `The language is ${locale}`);
		setupApplicationMenu();
		updateTrayMenu(trayShowsRecording);
		languageChanged(locale);
		if (editorWindow && !editorWindow.isDestroyed()) {
			editorWindow.setTitle(say("editor.windowTitle"));
		}
	});

	ipcMain.handle("update-global-shortcut", (_, binding: ShortcutBinding) => {
		const success = registerOpenAppShortcut(binding, showMainWindow);
		return { success };
	});

	setMainLocale(getSettings().language);
	createTray();
	updateTrayMenu();
	setupApplicationMenu();
	await ensureRecordingsDir();

	({ finishWithoutRecorder } = registerIpcHandlers(
		async () => {
			if (await mayReplaceEditor()) createEditorWindowWrapper();
		},
		createSourceSelectorWindowWrapper,
		createCountdownOverlayWindowWrapper,
		activeAppWindow,
		() => sourceSelectorWindow,
		() => countdownOverlayWindow,
		(recording: boolean, sourceName: string) => {
			selectedSourceName = sourceName;
			if (!tray) createTray();
			updateTrayMenu(recording);
			onRecordingStateChanged(recording);
			if (recording) sourceSelectorWindow?.close();
		},
		switchToRecorder,
	));

	await loadAndRegisterGlobalShortcut(showMainWindow);
	registerClipKeep({
		getRecorder,
		peekRecorder: () => hudWindow,
		putRecorderAway,
		bringRecorderBack,
		showRecorder: showMainWindow,
		selectSource: selectCaptureSource,
		getStoredRecording,
		adoptRecording: adoptFinishedRecording,
		openInEditor,
	});

	// After the capture tools' own check, which may put quitting off to save a recording.
	app.on("before-quit", (event) => {
		if (event.defaultPrevented) return;
		isQuitting = true;
		setTimeout(() => {
			isQuitting = false;
		}, 500);
	});

	createWindow();
	void listenToBrowsers();
});
