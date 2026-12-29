import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { release as systemVersion } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
	app,
	BrowserWindow,
	clipboard,
	type Display,
	desktopCapturer,
	dialog,
	globalShortcut,
	ipcMain,
	type NativeImage,
	nativeImage,
	screen,
	shell,
	systemPreferences,
} from "electron";
import { captureBaseName } from "../../src/clipkeep/names";
import {
	type ClipKeepSettings,
	HOTKEY_ACTIONS,
	type HotkeyAction,
	normalizeSettings,
} from "../../src/clipkeep/settings";
import type {
	ActionResult,
	AddedScreenshot,
	CaptureMode,
	DriveStep,
	ExportStep,
	ExtensionSetupStep,
	LibraryView,
	OverlayInit,
	PopupData,
	RecorderState,
	RecordingTrouble,
	Rect,
	SettingsPayload,
	StartRecordingCommand,
	UpdateStep,
	UploadStep,
} from "../../src/clipkeep/types";
import { errorText, inEnglish, mainT, SaidError, say } from "../i18n";
import { showHudBeside } from "../windows";
import { exportedFiles } from "./access";
import {
	type BrowserAction,
	type BrowserReply,
	extensionFolder,
	installExtensionFolder,
	startBrowserBridge,
} from "./browser";
import { isKept, keepCapture, noteCapture } from "./captures";
import { type CleanupHost, findOld, removeOldCaptures, startCleanup } from "./cleanup";
import {
	connect,
	disconnect,
	driveState,
	forgetUpload,
	hasAccount,
	isConnected,
	isUploading,
	moveUpload,
	startDrive,
	stopConnecting,
	upload,
	uploadedLink,
} from "./drive";
import {
	copyFileToClipboard,
	copyPicture,
	isImageFile,
	isLibraryFile,
	listLibrary,
	publishRecording,
	recoverRecordings,
	renameItem,
	saveNew,
	tidyWebcamVideos,
	trashItem,
	writeWhole,
} from "./library";
import { log, openLog, saveLogCopy } from "./log";
import { inSize, noteExport, noteFreeSpace, noteMemory, startMeasuring } from "./measure";
import { getLibraryDir, getSettings, isSyncedFolder, updateSettings } from "./settings";
import {
	forgetInstall,
	startUpdates,
	updateChoiceChanged,
	updateState,
	updateStep,
} from "./updates";
import {
	createAnnotateWindow,
	createAreaOverlay,
	createLibraryWindow,
	createRegionFrame,
	createSavedPopup,
} from "./windows";
import { printScreenIsFree, quickPicture, startWindowsApi } from "./windowsApi";

/** What the capture tools need from the recorder and editor. */
export interface ClipKeepHost {
	/** The floating recorder bar, created if needed and finished loading. */
	getRecorder: () => Promise<BrowserWindow>;
	peekRecorder: () => BrowserWindow | null;
	/** After a recording that the bar only came for, or one that was called off. */
	putRecorderAway: () => void;
	/** Quitting was called off after it had already closed the bar. */
	bringRecorderBack: () => void;
	/** Bring the recorder bar to the front. */
	showRecorder: () => void;
	selectSource: (source: Electron.DesktopCapturerSource, region: Rect | null) => void;
	/** The recording that was just stored, and whether it is already a normal MP4. */
	getStoredRecording: () => {
		path: string;
		createdAt: number;
		hasWebcam: boolean;
		native: boolean;
	} | null;
	/** Point the current session at the finished file and keep its session info with it. */
	adoptRecording: (finalPath: string) => Promise<void>;
	/** Returns false when the person chose to keep working on unsaved edits. */
	openInEditor: (videoPath: string) => Promise<boolean>;
}

let host: ClipKeepHost;
let recording = false;
/** From the moment a recording is asked for until it runs, or is called off. */
let starting = false;
/** The recording was asked for again before the recorder had heard of it. */
let calledOff = false;
/** The recorder is still writing or handing over what it recorded. */
let saving = false;
let publishing = 0;
let hotkeysPaused = false;
let extensionReady = false;
let popup: BrowserWindow | null = null;
let popupData: PopupData | null = null;
let library: BrowserWindow | null = null;
let regionFrame: BrowserWindow | null = null;
let recordingArea: { display: Display; region: Rect } | null = null;
let failedHotkeys: string[] = [];
const annotators = new Map<number, { path: string; dirty: boolean }>();

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const alive = (win: BrowserWindow | null): win is BrowserWindow => !!win && !win.isDestroyed();

// ---------------------------------------------------------------- screen grabs

interface DisplayGrab {
	display: Display;
	image: NativeImage;
	/** Known already when the picture was taken in Electron's own way. */
	source?: Electron.DesktopCapturerSource;
}

/** What a recording needs to know about a screen. Finding out can take a second or two. */
const sources = new Map<number, Promise<Electron.DesktopCapturerSource>>();

function sourceOf(display: Display): Promise<Electron.DesktopCapturerSource> {
	const known = sources.get(display.id);
	if (known) return known;
	const finding = desktopCapturer
		.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } })
		.then((all) => pickSource(all, display));
	sources.set(display.id, finding);
	// Not remembered, so the next recording asks again.
	finding.catch(() => sources.delete(display.id));
	return finding;
}

function pickSource(all: Electron.DesktopCapturerSource[], display: Display) {
	const position = screen.getAllDisplays().findIndex((candidate) => candidate.id === display.id);
	// Some Linux setups leave display_id empty; fall back to matching by position in the list.
	const source =
		all.find((candidate) => candidate.display_id === String(display.id)) ?? all[position] ?? all[0];
	if (!source) throw new SaidError("capture.noPicture");
	return source;
}

async function grabDisplays(displays: Display[]): Promise<DisplayGrab[]> {
	const grabs: DisplayGrab[] = [];
	// Every call takes a picture of every screen, so screens of the same size share one.
	const bySize = new Map<string, Electron.DesktopCapturerSource[]>();
	for (const display of displays) {
		const quick = quickPicture(display);
		if (quick) {
			grabs.push({ display, image: quick });
			continue;
		}
		const width = Math.round(display.bounds.width * display.scaleFactor);
		const height = Math.round(display.bounds.height * display.scaleFactor);
		const size = `${width}x${height}`;
		const found =
			bySize.get(size) ??
			(await desktopCapturer.getSources({
				types: ["screen"],
				thumbnailSize: { width, height },
			}));
		bySize.set(size, found);
		const source = pickSource(found, display);
		if (source.thumbnail.isEmpty()) throw new SaidError("capture.noPicture");
		grabs.push({ display, image: source.thumbnail, source });
	}
	return grabs;
}

async function ensureScreenPermission(): Promise<boolean> {
	if (process.platform !== "darwin") return true;
	if (systemPreferences.getMediaAccessStatus("screen") === "granted") return true;
	// Asking for sources is what makes macOS show its permission prompt.
	await desktopCapturer
		.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } })
		.catch(() => []);
	if (systemPreferences.getMediaAccessStatus("screen") === "granted") return true;
	const { response } = await dialog.showMessageBox({
		type: "info",
		message: say("capture.permission"),
		detail: say("capture.permissionHint"),
		buttons: [say("capture.openSystemSettings"), say("capture.notNow")],
		defaultId: 0,
		cancelId: 1,
	});
	if (response === 0) {
		await shell.openExternal(
			"x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
		);
	}
	return false;
}

/**
 * How long a hidden window can still be in a picture of the screen. From Windows 10 version 2004
 * the bar and the popup are left out of every capture (`setContentProtection`), so there it only
 * has to be gone before the selector appears.
 */
const HIDING_MS =
	process.platform === "win32" && Number(systemVersion().split(".")[2]) >= 19041 ? 30 : 150;

/** Take our own floating windows off screen while grabbing, then put them back. */
async function withoutOwnWindows<T>(
	work: () => Promise<T>,
	beforeReturning?: (result: T) => Promise<void> | undefined,
): Promise<T> {
	const startedAt = Date.now();
	closePopup();
	const closedAt = Date.now();
	const recorder = host.peekRecorder();
	const wasVisible = alive(recorder) && recorder.isVisible() && !recorder.isMinimized();
	if (wasVisible) recorder.hide();
	const hiddenAt = Date.now();
	if (wasVisible) await wait(HIDING_MS);
	log(
		"DEBUG",
		"capture",
		`Out of the way: ${closedAt - startedAt} ms for the popup, ${hiddenAt - closedAt} for the bar, ${Date.now() - hiddenAt} waiting`,
	);
	try {
		const result = await work();
		await beforeReturning?.(result);
		return result;
	} finally {
		if (wasVisible && alive(recorder)) recorder.showInactive();
	}
}

// ---------------------------------------------------------------- area picker

const MIN_AREA = 8;

interface PickedArea {
	grab: DisplayGrab;
	/** null means the whole display was chosen with a plain click. */
	rect: Rect | null;
}

/** A selector window. It asks for its picture as soon as it has loaded, and gets it once there is one. */
interface Selector {
	win: BrowserWindow;
	id: number;
	init: OverlayInit | null;
	give: (init: OverlayInit) => void;
	given: Promise<OverlayInit>;
	/** Called when the picture is on the still hidden window. */
	drawn: () => void;
}

const selectors = new Map<number, Selector>();
/** Loaded in advance, one for each screen, because loading takes most of the time. */
const spares = new Map<number, Selector>();
const SELECTOR_GIVES_UP_MS = 10_000;

function makeSelector(display: Display): Selector {
	const win = createAreaOverlay(display);
	let give: Selector["give"] = () => undefined;
	const given = new Promise<OverlayInit>((resolve) => {
		give = resolve;
	});
	const selector: Selector = {
		win,
		id: win.webContents.id,
		init: null,
		give,
		given,
		drawn: () => undefined,
	};
	selectors.set(selector.id, selector);
	win.on("closed", () => selectors.delete(selector.id));
	// Closing it also calls off choosing an area, instead of leaving a dead window over the screen.
	win.webContents.on("render-process-gone", () => setImmediate(() => alive(win) && win.destroy()));
	return selector;
}

function dropSpares() {
	for (const { win } of spares.values()) if (!win.isDestroyed()) win.destroy();
	spares.clear();
}

function takeSelector(display: Display): Selector {
	const spare = spares.get(display.id);
	spares.delete(display.id);
	if (spare && alive(spare.win)) return spare;
	return makeSelector(display);
}

let preparing: NodeJS.Timeout | null = null;

/** Load the next selectors once things are quiet. A recording shouldn't have to share with them. */
function prepareSelectors(delay = 1000) {
	if (preparing) clearTimeout(preparing);
	preparing = setTimeout(() => {
		preparing = null;
		if (finishPicking || recording || isStarting()) return;
		for (const display of screen.getAllDisplays()) {
			if (spares.has(display.id)) continue;
			const spare = makeSelector(display);
			spares.set(display.id, spare);
			spare.win.on("closed", () => {
				if (spares.get(display.id) === spare) spares.delete(display.id);
			});
		}
	}, delay);
}

/** A selector made for another size or place would not cover its screen. */
function screensChanged() {
	dropSpares();
	sources.clear();
	prepareSelectors();
}

let finishPicking: ((senderId: number | null, rect: Rect | null) => void) | null = null;

function clampRect(rect: Rect, size: { width: number; height: number }): Rect | null {
	if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return null;
	const x = Math.max(0, Math.min(size.width, rect.x));
	const y = Math.max(0, Math.min(size.height, rect.y));
	const width = Math.min(size.width - x, rect.width);
	const height = Math.min(size.height - y, rect.height);
	return width >= MIN_AREA && height >= MIN_AREA ? { x, y, width, height } : null;
}

async function pickArea(mode: CaptureMode, askedAt: number): Promise<PickedArea | null> {
	if (finishPicking) return null;
	let overlays: Array<{ win: BrowserWindow; grab: DisplayGrab; id: number }> = [];
	let givesUp: NodeJS.Timeout | undefined;
	// Claim the slot before the first await, so a second hotkey press can't open a second set.
	finishPicking = () => undefined;
	// Started from the browser, Windows may leave the keyboard with the browser until a click.
	// Escape has to work regardless.
	const escapeWorks = globalShortcut.register("Escape", () => finishPicking?.(null, null));
	try {
		const startedAt = Date.now();
		const grabs = await grabDisplays(screen.getAllDisplays());
		const grabbedAt = Date.now();
		return await new Promise<PickedArea | null>((resolve, reject) => {
			givesUp = setTimeout(
				() => reject(new SaidError("capture.selectorFailed")),
				SELECTOR_GIVES_UP_MS,
			);
			finishPicking = (senderId, rect) => {
				const chosen = overlays.find((overlay) => overlay.id === senderId);
				const size = rect ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : "whole screen";
				log(
					"INFO",
					"capture",
					`${chosen ? `Area chosen (${size})` : "Choosing an area was called off"} after ${Date.now() - grabbedAt} ms`,
				);
				resolve(chosen ? { grab: chosen.grab, rect } : null);
			};
			overlays = grabs.map((grab) => {
				const prepared = alive(spares.get(grab.display.id)?.win ?? null);
				const selector = takeSelector(grab.display);
				const { win, id } = selector;
				selector.init = {
					mode,
					image: `data:image/jpeg;base64,${grab.image.toJPEG(90).toString("base64")}`,
					width: grab.display.bounds.width,
					height: grab.display.bounds.height,
				};
				win.on("closed", () => finishPicking?.(null, null));
				selector.drawn = () => {
					if (win.isDestroyed() || win.isVisible()) return;
					clearTimeout(givesUp);
					win.show();
					// While the person chooses, so the recording doesn't have to wait for it. It can hold up
					// everything for a moment, so the selector goes first.
					if (mode === "record" && !grab.source) {
						setTimeout(() => sourceOf(grab.display).catch(() => undefined), 300);
					}
					const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
					if (cursorDisplay.id === grab.display.id) win.focus();
					const now = Date.now();
					log(
						"INFO",
						"capture",
						`Area selector shown after ${now - askedAt} ms: ${startedAt - askedAt} hiding the bar, ${grabbedAt - startedAt} picture, ${now - grabbedAt} window${prepared ? "" : ", which was not loaded yet"}`,
					);
				};
				selector.give(selector.init);
				return { win, grab, id };
			});
		});
	} finally {
		finishPicking = null;
		clearTimeout(givesUp);
		if (escapeWorks) globalShortcut.unregister("Escape");
		keepPrintScreen();
		for (const { win } of overlays) if (!win.isDestroyed()) win.destroy();
		prepareSelectors();
	}
}

// ---------------------------------------------------------------- screenshots

function cropToArea(grab: DisplayGrab, rect: Rect | null): NativeImage {
	if (!rect) return grab.image;
	const size = grab.image.getSize();
	const scaleX = size.width / grab.display.bounds.width;
	const scaleY = size.height / grab.display.bounds.height;
	const x = Math.round(rect.x * scaleX);
	const y = Math.round(rect.y * scaleY);
	return grab.image.crop({
		x,
		y,
		width: Math.min(size.width - x, Math.round(rect.width * scaleX)),
		height: Math.min(size.height - y, Math.round(rect.height * scaleY)),
	});
}

async function saveScreenshot(image: NativeImage): Promise<void> {
	const startedAt = Date.now();
	const png = image.toPNG();
	const encodedAt = Date.now();
	const filePath = await saveNew(
		getLibraryDir(),
		captureBaseName("Screenshot", new Date()),
		".png",
		png,
	);
	noteCapture(filePath);
	const { width, height } = image.getSize();
	const savedAt = Date.now();
	log(
		"INFO",
		"capture",
		`Screenshot saved in ${savedAt - startedAt} ms: ${encodedAt - startedAt} making the file, ${savedAt - encodedAt} writing it, ${width}x${height}, ${inSize(png.length)}`,
	);

	const settings = getSettings();
	const copied = settings.copyToClipboard && (await tryToCopy(png));
	notifyLibrary();
	if (settings.afterScreenshot === "editor") {
		openAnnotator(filePath);
		return;
	}
	if (settings.afterScreenshot === "upload") uploadByItself(filePath);
	showPopup({
		path: filePath,
		name: path.parse(filePath).name,
		kind: "screenshot",
		thumbnail: image.resize({ width: Math.min(width, 720), quality: "good" }).toDataURL(),
		copied,
		hasWebcam: false,
	});
}

/** A choice to upload means nothing without an account, so new captures are just saved again. */
async function stopUploadingByItself() {
	const { afterRecording, afterScreenshot } = getSettings();
	if (afterRecording !== "upload" && afterScreenshot !== "upload") return;
	await applySettings({
		...(afterRecording === "upload" ? { afterRecording: "popup" } : {}),
		...(afterScreenshot === "upload" ? { afterScreenshot: "popup" } : {}),
	});
	settingsChanged();
}

/** The capture is safe on this computer already, so this never gets in its way. */
function uploadByItself(filePath: string) {
	if (!hasAccount()) return;
	upload(filePath).catch(() => log("WARN", "drive", "A new capture couldn't be uploaded"));
}

/** One picture of the screen, or of the area the person chooses. Neither image nor error: called off. */
async function takePicture(
	kind: "area" | "screen",
): Promise<{ image?: NativeImage; error?: string }> {
	if (finishPicking) return { error: say("capture.alreadyChoosing") };
	const askedAt = Date.now();
	log(
		"DEBUG",
		"capture",
		`Asked for a screenshot of ${kind === "area" ? "an area" : "the screen"}`,
	);
	if (!(await ensureScreenPermission())) {
		return { error: say("capture.permissionNeeded") };
	}
	const image = await withoutOwnWindows(async () => {
		if (kind === "screen") {
			const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
			const { image } = (await grabDisplays([display]))[0];
			log("INFO", "capture", `Picture of the screen taken after ${Date.now() - askedAt} ms`);
			return image;
		}
		const picked = await pickArea("screenshot", askedAt);
		return picked ? cropToArea(picked.grab, picked.rect) : null;
	});
	return image ? { image } : {};
}

async function takeScreenshot(kind: "area" | "screen"): Promise<ActionResult> {
	const { image, error } = await takePicture(kind);
	if (!image) return { success: false, error };
	await saveScreenshot(image);
	return { success: true };
}

/** How long an ordinary window takes to fade out. Until then it would be in the picture. */
const FADING_MS = 250;

/** Another screenshot for the one being edited. It goes to that window only, and isn't saved. */
async function addScreenshot(win: BrowserWindow): Promise<AddedScreenshot> {
	if (finishPicking) return { success: false, error: say("capture.alreadyChoosing") };
	win.hide();
	try {
		await wait(FADING_MS);
		const { image, error } = await takePicture("area");
		return image
			? { success: true, data: new Uint8Array(image.toPNG()) }
			: { success: false, error };
	} catch (error) {
		console.error("[clipkeep] Adding a screenshot failed:", error);
		return { success: false, error: errorText(error) };
	} finally {
		if (alive(win)) win.show();
	}
}

// ---------------------------------------------------------------- recording

/** Hand a recording to the recorder bar. False if it was called off just before. */
async function beginRecording(
	{ display, source: known }: Pick<DisplayGrab, "display" | "source">,
	region: Rect | null,
): Promise<boolean> {
	const [source, recorder] = await Promise.all([known ?? sourceOf(display), host.getRecorder()]);
	if (calledOff) return false;
	host.selectSource(source, region);
	const command: StartRecordingCommand = {
		region,
		displaySize: { width: display.bounds.width, height: display.bounds.height },
	};
	const { width, height } = region ?? display.bounds;
	log(
		"INFO",
		"capture",
		`Asking to record ${region ? "an area" : "the screen"}, ${Math.round(width)}x${Math.round(height)} at ${display.scaleFactor}x`,
	);
	recordingArea = region ? { display, region } : null;
	startingAt = Date.now();
	recorder.webContents.send("clipkeep:start-recording", command);
	return true;
}

function callOff() {
	calledOff = true;
	host.peekRecorder()?.webContents.send("clipkeep:cancel-countdown");
}

async function startRecording(kind: "area" | "screen"): Promise<ActionResult> {
	if (recording) {
		stopRecording();
		return { success: true };
	}
	if (finishPicking) return { success: false, error: say("capture.alreadyChoosing") };
	if (isStarting()) {
		// Asking again before it runs calls it off. Changing the screen now would record the new
		// choice under the old countdown.
		callOff();
		return { success: true };
	}
	starting = true;
	calledOff = false;
	const askedAt = Date.now();
	log("DEBUG", "capture", `Asked to record ${kind === "area" ? "an area" : "the screen"}`);
	let asked = false;
	try {
		if (!(await ensureScreenPermission())) {
			return { success: false, error: say("capture.permissionNeeded") };
		}
		if (kind === "screen") {
			const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
			asked = await beginRecording({ display }, null);
		} else {
			const picked = await withoutOwnWindows(
				() => pickArea("record", askedAt),
				(area) => (area?.rect ? putBarBeside(area.grab.display, area.rect) : undefined),
			);
			if (!picked) return { success: false };
			calledOff = false;
			asked = await beginRecording(picked.grab, picked.rect);
		}
		// Once asked, the recorder says when it has started or stopped trying.
		return { success: true };
	} finally {
		if (!asked) {
			starting = false;
			putBarBack();
		}
	}
}

/** The bar keeps out of the area that is recorded, small and flat. */
async function putBarBeside({ bounds }: Display, region: Rect) {
	const recorder = host.peekRecorder();
	if (!alive(recorder)) return;
	showHudBeside({ ...region, x: bounds.x + region.x, y: bounds.y + region.y });
	recorder.webContents.send("clipkeep:bar-beside-area", true);
	// Time to become small, so it doesn't change in sight.
	await wait(80);
}

/** After a recording, or when it didn't come to one. Starting one over goes through a stop too. */
function putBarBack() {
	setTimeout(() => {
		if (recording || starting) return;
		showHudBeside(null);
		host.peekRecorder()?.webContents.send("clipkeep:bar-beside-area", false);
		host.putRecorderAway();
	}, 300);
}

const recorderWorks = () => {
	const recorder = host.peekRecorder();
	return alive(recorder) && !recorder.webContents.isCrashed();
};
const isStarting = () => starting && recorderWorks();
const isSaving = () => publishing > 0 || (saving && recorderWorks());

/** What the extension shows: whether its buttons would start or stop something. */
export function captureState(): "idle" | "starting" | "recording" {
	if (recording) return "recording";
	return isStarting() || finishPicking ? "starting" : "idle";
}

export function stopRecording() {
	host.peekRecorder()?.webContents.send("stop-recording-from-tray");
}

/** When the recorder began to start, when it was running, and when it had stopped. */
let startingAt = 0;
let startedAt = 0;
let stoppedAt = 0;

export function onRecordingStateChanged(isRecording: boolean) {
	if (recording !== isRecording) {
		const now = Date.now();
		if (isRecording) {
			startedAt = now;
			const { countdownSeconds } = getSettings();
			log(
				"INFO",
				"capture",
				`Recording started after ${now - startingAt} ms, with a countdown of ${countdownSeconds} s`,
			);
			void noteFreeSpace("The drive it is recorded to", app.getPath("userData"));
		} else {
			stoppedAt = now;
			log("INFO", "capture", `Recording stopped after ${((now - startedAt) / 1000).toFixed(1)} s`);
		}
		noteMemory(isRecording ? "at the start of a recording" : "at the end of a recording");
	}
	recording = isRecording;
	if (!isRecording) {
		prepareSelectors();
		putBarBack();
	} else if (recordingArea) {
		void putBarBeside(recordingArea.display, recordingArea.region);
	}
	if (alive(regionFrame)) regionFrame.destroy();
	regionFrame =
		isRecording && recordingArea
			? createRegionFrame(recordingArea.display, recordingArea.region)
			: null;
}

/**
 * The recorder bar crashed or was closed. It can't say any more that it stopped, so without this
 * the app would wait for it until a restart, with whatever it was recording out of reach.
 */
export async function recorderLost(finishFiles: (wasRecording: boolean) => Promise<void>) {
	const wasRecording = recording;
	if (!wasRecording && !starting && !saving) return;
	log("WARN", "capture", `The recorder bar is gone while ${wasRecording ? "recording" : "busy"}`);
	starting = false;
	saving = false;
	publishing++;
	try {
		await finishFiles(wasRecording);
	} catch (error) {
		console.error("[clipkeep] finishing the lost recording failed:", error);
	} finally {
		publishing--;
	}
	recording = false;
	// It may have crashed while its recording was being saved.
	while (publishing > 0) await wait(100);
	// With a new recording running, this one waits for the next start.
	if (recording || starting) return;
	await recoverEarlierRecordings();
	if (wasRecording) tellAboutTrouble("recorderGone");
}

/** Quick save: the recording lands in the library and on the clipboard, no editor needed. */
async function finishRecording(): Promise<ActionResult> {
	const stored = host.getStoredRecording();
	if (!stored) return { success: false, error: say("capture.nothingToSave") };
	const askedAt = Date.now();
	let finalPath: string;
	publishing++;
	try {
		finalPath = await publishRecording(stored.path, stored.createdAt, stored.native);
		await host.adoptRecording(finalPath);
	} finally {
		publishing--;
	}
	const { size } = await fs.stat(finalPath);
	const now = Date.now();
	log(
		"INFO",
		"capture",
		`Recording saved ${now - stoppedAt} ms after it stopped, ${now - askedAt} of them to put it in the library, as ${path.extname(finalPath)}, ${inSize(size)}`,
	);
	const settings = getSettings();
	const copied = settings.copyToClipboard && (await copyFileToClipboard(finalPath));
	notifyLibrary();
	if (settings.afterRecording === "editor" && (await host.openInEditor(finalPath))) {
		return { success: true, path: finalPath };
	}
	// With a webcam there are two videos, so the person chooses: put them together first, or not.
	if (settings.afterRecording === "upload" && !stored.hasWebcam) uploadByItself(finalPath);
	showPopup({
		path: finalPath,
		name: path.parse(finalPath).name,
		kind: "recording",
		thumbnail: null,
		copied,
		hasWebcam: stored.hasWebcam,
	});
	return { success: true, path: finalPath };
}

// ---------------------------------------------------------------- windows

function closePopup() {
	if (alive(popup)) popup.destroy();
	popup = null;
	popupData = null;
}

function showPopup(data: PopupData) {
	closePopup();
	popupData = data;
	const win = createSavedPopup(hasAccount());
	popup = win;
	win.on("closed", () => {
		if (popup === win) {
			popup = null;
			popupData = null;
		}
	});
}

let libraryView: LibraryView = "captures";

export function openLibrary(view: LibraryView) {
	libraryView = view;
	if (alive(library)) {
		const { webContents } = library;
		const tell = () => {
			if (alive(library)) library.webContents.send("clipkeep:library-view", libraryView);
		};
		if (webContents.isLoading()) webContents.once("did-finish-load", () => setTimeout(tell, 300));
		else tell();
		if (library.isMinimized()) library.restore();
		library.show();
		library.focus();
		return;
	}
	library = createLibraryWindow(view);
	const resumeHotkeys = () => {
		if (!hotkeysPaused) return;
		hotkeysPaused = false;
		registerHotkeys();
	};
	library.webContents.on("render-process-gone", resumeHotkeys);
	library.on("focus", () => {
		retryHotkeys();
		void lookAtWindowsSwitch();
	});
	library.on("closed", () => {
		library = null;
		resumeHotkeys();
	});
}

function notifyLibrary() {
	if (alive(library)) library.webContents.send("clipkeep:library-changed");
}

function openAnnotator(filePath: string) {
	const win = createAnnotateWindow(path.parse(filePath).name);
	const id = win.webContents.id;
	annotators.set(id, { path: filePath, dirty: false });
	win.on("close", (event) => {
		if (!annotators.get(id)?.dirty) return;
		// It hides while another screenshot is taken, and a question about it needs it there.
		if (!win.isVisible()) win.show();
		const choice = dialog.showMessageBoxSync(win, {
			type: "question",
			message: say("annotate.closeUnsaved"),
			buttons: [say("annotate.keepEditing"), say("annotate.closeAnyway")],
			defaultId: 0,
			cancelId: 0,
		});
		if (choice !== 0) return;
		event.preventDefault();
		forgetInstall();
		host.bringRecorderBack();
	});
	win.on("closed", () => annotators.delete(id));
}

// ---------------------------------------------------------------- hotkeys and settings

const HOTKEY_HANDLERS: Record<HotkeyAction, () => Promise<ActionResult>> = {
	screenshotArea: () => takeScreenshot("area"),
	screenshotScreen: () => takeScreenshot("screen"),
	recordArea: () => startRecording("area"),
	recordScreen: () => startRecording("screen"),
};

/** Run a capture started from a hotkey or menu, where there is no window to show an error in. */
export function runCapture(action: HotkeyAction, by = "the tray menu") {
	log("DEBUG", "capture", `${action} from ${by}`);
	HOTKEY_HANDLERS[action]()
		.then(({ error }) => {
			if (error) log("WARN", "capture", `${action} did not run: ${inEnglish(error)}`);
		})
		.catch((error) => {
			console.error(`[clipkeep] ${action} failed:`, error);
			dialog.showErrorBox(say("capture.screenFailed"), errorText(error));
		});
}

/** Long enough for the browser to take the extension's own little window off the screen. */
const BROWSER_WINDOW_CLOSES_MS = 400;
let browserCapture: NodeJS.Timeout | null = null;

function handleBrowserAction(action: BrowserAction): BrowserReply {
	const state = browserCapture ? "starting" : captureState();
	if (action === "status") return { success: true, state };
	if (action === "stop") {
		if (browserCapture) clearTimeout(browserCapture);
		browserCapture = null;
		if (recording) stopRecording();
		else {
			finishPicking?.(null, null);
			if (isStarting()) callOff();
		}
		return { success: true, state };
	}
	if (state !== "idle") {
		const error =
			state === "recording" ? "ClipKeep is already recording." : "ClipKeep is already starting.";
		return { success: false, state, error };
	}
	log("INFO", "browser", `The extension asked for ${action}`);
	browserCapture = setTimeout(() => {
		browserCapture = null;
		// A hotkey pressed in the meantime was quicker. Running this too would stop that one.
		if (captureState() === "idle") runCapture(action, "the extension");
	}, BROWSER_WINDOW_CLOSES_MS);
	return { success: true, state: "starting" };
}

/** Remember that the extension works here, so that Settings can say so. */
function noteExtension(version: string) {
	if (getSettings().extensionSeen === version) return;
	log("INFO", "browser", `The extension is connected, version ${version}`);
	void updateSettings({ extensionSeen: version }).then(settingsChanged);
}

function settingsChanged() {
	if (alive(library)) library.webContents.send("clipkeep:settings-changed");
}

/** Starts listening once the recorder is up, so a request that opened the app finds it ready. */
export async function listenToBrowsers() {
	try {
		const recorder = host.peekRecorder();
		if (alive(recorder) && recorder.webContents.isLoading()) {
			await new Promise<void>((resolve) => {
				recorder.webContents.once("did-stop-loading", () => resolve());
			});
			await wait(300);
		}
		await startBrowserBridge(handleBrowserAction, noteExtension);
	} catch (error) {
		log("WARN", "browser", "The browser extension can't start captures:", error);
	}
}

const registered = new Set<string>();

function registerHotkeys() {
	for (const accelerator of registered) globalShortcut.unregister(accelerator);
	registered.clear();
	if (hotkeysPaused) return;
	failedHotkeys = [];
	const { hotkeys, printScreen } = getSettings();
	const register = (name: string, accelerator: string, run: () => void) => {
		let ok = false;
		try {
			ok = !registered.has(accelerator) && globalShortcut.register(accelerator, run);
		} catch {
			// Electron throws on an accelerator it can't parse.
		}
		if (ok) {
			registered.add(accelerator);
		} else {
			failedHotkeys.push(name);
			log("WARN", "capture", `The hotkey ${accelerator} for ${name} is taken or not valid`);
		}
	};
	for (const action of HOTKEY_ACTIONS) {
		if (hotkeys[action]) register(action, hotkeys[action], () => runCapture(action, "its hotkey"));
	}
	if (printScreen !== "windows" && process.platform !== "darwin") {
		register("printScreen", "PrintScreen", onPrintScreen);
	}
}

function onPrintScreen() {
	const { printScreen } = getSettings();
	if (printScreen === "windows") return;
	setTimeout(keepPrintScreen, 100);
	if (printScreen === "recorder") host.showRecorder();
	else runCapture(printScreen, "Print Screen");
}

/**
 * While its own switch for the key is on, Windows takes the key away again after a press, and
 * Electron doesn't notice. So look now and then, and take it back.
 */
function keepPrintScreen() {
	if (hotkeysPaused || process.platform === "darwin") return;
	if (getSettings().printScreen === "windows") return;
	const had = registered.has("PrintScreen");
	const free = printScreenIsFree();
	if (had && free === false) return;
	if (had) globalShortcut.unregister("PrintScreen");
	const has = globalShortcut.register("PrintScreen", onPrintScreen);
	if (has && free && had) {
		log("INFO", "capture", "ClipKeep had lost the Print Screen key, and took it back");
	}
	if (has === had) return;
	if (has) registered.add("PrintScreen");
	else registered.delete("PrintScreen");
	failedHotkeys = failedHotkeys.filter((name) => name !== "printScreen");
	if (!has) failedHotkeys.push("printScreen");
	log(has ? "INFO" : "WARN", "capture", `The Print Screen key is ${has ? "free again" : "taken"}`);
	settingsChanged();
}

/** Whether Windows opens Snipping Tool with the key. Windows 11 does so without a choice too. */
let windowsWantsPrintScreen: boolean | null = null;

async function lookAtWindowsSwitch() {
	if (process.platform !== "win32") return;
	const reg = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
	const { stdout } = await promisify(execFile)(
		reg,
		["query", "HKCU\\Control Panel\\Keyboard", "/v", "PrintScreenKeyForSnippingEnabled"],
		{ windowsHide: true },
	).catch(() => ({ stdout: "" }));
	const wants = !/REG_DWORD\s+0x0\s/.test(stdout);
	if (wants === windowsWantsPrintScreen) return;
	windowsWantsPrintScreen = wants;
	log("INFO", "capture", `The Windows switch for the Print Screen key is ${wants ? "on" : "off"}`);
	settingsChanged();
}

/** Another app may have let go of a key since, such as after a change in the Windows settings. */
function retryHotkeys() {
	if (hotkeysPaused || failedHotkeys.length === 0) return;
	const before = failedHotkeys.join();
	registerHotkeys();
	if (failedHotkeys.join() !== before) settingsChanged();
}

function settingsPayload(): SettingsPayload {
	const settings = getSettings();
	return {
		settings,
		platform: process.platform,
		libraryIsSynced: isSyncedFolder(settings.libraryDir),
		failedHotkeys,
		windowsWantsPrintScreen: windowsWantsPrintScreen === true,
		extensionFolder: extensionReady ? extensionFolder() : null,
		version: app.getVersion(),
		update: updateState(),
	};
}

/** The folder can say something about the person, so only whether there is a new one is noted. */
function noteSettings(what: string, { libraryDir, ...others }: Partial<ClipKeepSettings>) {
	const folder = what === "Changed" && libraryDir ? ", and the folder" : "";
	log("INFO", "settings", `${what}: ${JSON.stringify(others)}${folder}`);
}

async function applySettings(patch: Partial<ClipKeepSettings>): Promise<SettingsPayload> {
	await updateSettings(patch);
	noteSettings("Changed", patch);
	if (patch.hotkeys || patch.printScreen) {
		hotkeysPaused = false;
		registerHotkeys();
	}
	if (patch.openAtLogin !== undefined && app.isPackaged) {
		app.setLoginItemSettings({ openAtLogin: getSettings().openAtLogin });
	}
	if (patch.updates) updateChoiceChanged();
	return settingsPayload();
}

// ---------------------------------------------------------------- old captures

const cleanupHost: CleanupHost = {
	isBusy: () => recording || isSaving() || isStarting() || finishPicking !== null,
	isOpen: (filePath) =>
		isUploading(filePath) ||
		[...annotators.values()].some((entry) => path.resolve(entry.path) === path.resolve(filePath)),
	changed: notifyLibrary,
};

/** Say what a choice would remove right away, before it does. */
async function mayRemoveOld(patch: Partial<ClipKeepSettings>): Promise<boolean> {
	const settings = normalizeSettings({ ...getSettings(), ...patch }, getLibraryDir());
	const old = await findOld(settings);
	if (old.length === 0) return true;
	const recordings = old.filter((item) => item.kind === "recording").length;
	const megabytes = old.reduce((sum, item) => sum + item.sizeBytes, 0) / 1024 ** 2;
	const { response } = await dialog.showMessageBox({
		type: "warning",
		message: say("cleanup.question"),
		detail: `${say("cleanup.counts", {
			size: megabytes < 1 ? "<1" : Math.round(megabytes),
			recordings,
			screenshots: old.length - recordings,
		})} ${say(settings.removeForGood ? "cleanup.gone" : "cleanup.bin")}\n\n${say("cleanup.fromNowOn")}\n\n${say("cleanup.projects")}`,
		buttons: [
			say(settings.removeForGood ? "cleanup.delete" : "cleanup.move"),
			mainT("common", "actions.cancel"),
		],
		defaultId: 1,
		cancelId: 1,
	});
	return response === 0;
}

// ---------------------------------------------------------------- quitting

/** Quitting halfway through a recording would lose it, so finish it first. */
function guardQuit() {
	// A recorder that crashed never finishes. Its recording is picked up at the next start.
	const isBusy = () => (recording && recorderWorks()) || isSaving();
	let asking = false;
	let gaveUp = false;
	const finishThenQuit = async () => {
		if (recording) {
			const { response } = await dialog.showMessageBox({
				type: "question",
				message: say("recording.stopAndQuit"),
				detail: say("recording.stopAndQuitHint"),
				buttons: [say("recording.keepRecording"), say("recording.stopSaveQuit")],
				defaultId: 1,
				cancelId: 0,
			});
			if (response === 0) {
				forgetInstall();
				return;
			}
			stopRecording();
		}
		// What isn't saved by then is picked up at the next start.
		const deadline = Date.now() + 120_000;
		while (isBusy() && Date.now() < deadline) await wait(100);
		gaveUp = isBusy();
		app.quit();
	};
	app.on("before-quit", (event) => {
		if (gaveUp || !isBusy()) return;
		event.preventDefault();
		if (asking) return;
		asking = true;
		void finishThenQuit().finally(() => {
			asking = false;
		});
	});
}

async function tellAboutUnreadable(files: string[]) {
	const { response } = await dialog.showMessageBox({
		type: "info",
		message: say("recording.unreadable"),
		detail: say("recording.unreadableHint"),
		buttons: ["OK", say("recording.showFile")],
		defaultId: 0,
		cancelId: 0,
	});
	if (response === 1) shell.showItemInFolder(files[files.length - 1]);
}

const TROUBLE: RecordingTrouble[] = [
	"endedEarly",
	"recorderGone",
	"notSaved",
	"noWebcam",
	"empty",
	"notStarted",
	"minimised",
];

function tellAboutTrouble(kind: RecordingTrouble) {
	if (!TROUBLE.includes(kind)) return;
	log("WARN", "capture", `Recording trouble: ${kind}`);
	void dialog.showMessageBox({
		type: "warning",
		message: say(`recording.${kind}`),
		detail: say(`recording.${kind}Hint`),
		buttons: ["OK"],
	});
}

/** Save recordings an earlier run couldn't finish, and show the newest so it isn't a surprise. */
async function recoverEarlierRecordings() {
	publishing++;
	const { recovered, unreadable } = await recoverRecordings().finally(() => publishing--);
	void tidyWebcamVideos();
	if (unreadable.length > 0) void tellAboutUnreadable(unreadable);
	const newest = recovered.at(-1);
	if (!newest) return;
	notifyLibrary();
	if (recording || isStarting() || finishPicking) return;
	showPopup({
		path: newest,
		name: path.parse(newest).name,
		kind: "recording",
		thumbnail: null,
		copied: false,
		hasWebcam: false,
	});
}

// ---------------------------------------------------------------- wiring

/** The picture is safe in the library by now, so a clipboard that is in use is no reason to fail. */
async function tryToCopy(png: Buffer): Promise<boolean> {
	try {
		return await copyPicture(png);
	} catch (error) {
		log("WARN", "capture", "The picture couldn't be copied:", error);
		return false;
	}
}

function toJpeg(png: Buffer): Buffer {
	const image = nativeImage.createFromBuffer(png);
	if (image.isEmpty()) throw new SaidError("annotate.imageNotSaved");
	return image.toJPEG(95);
}

/** Only files in the library can be opened, copied, renamed or binned from a window. */
function handleFile(
	channel: string,
	work: (filePath: string, choice: unknown) => Promise<ActionResult>,
	isOurs: (filePath: unknown) => filePath is string = isLibraryFile,
) {
	ipcMain.handle(
		channel,
		async (_event, filePath: unknown, choice: unknown): Promise<ActionResult> => {
			if (!isOurs(filePath)) return { success: false, error: say("capture.notOurs") };
			try {
				return await work(filePath, choice);
			} catch (error) {
				return { success: false, error: errorText(error) };
			}
		},
	);
}

/** An export can be anywhere, and a GIF isn't kept in the library. */
const isUploadable = (filePath: unknown): filePath is string =>
	isLibraryFile(filePath) || (typeof filePath === "string" && exportedFiles.has(filePath));

const DRAG_ICON = nativeImage.createFromDataURL(
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAMUlEQVR42u3OIQEAAAgDsPcv/Q0RiInZEixdu4mAgICAgICAgICAgICAgICAgIDAcxA4Q0dQb8WgJ2oAAAAASUVORK5CYII=",
);

/** The recorder bar went back to recording a whole screen or window. */
export function clearRecordingArea() {
	recordingArea = null;
}

export function registerClipKeep(clipKeepHost: ClipKeepHost) {
	host = clipKeepHost;

	ipcMain.handle("clipkeep:recording-saved", async (): Promise<ActionResult> => {
		try {
			return await finishRecording();
		} catch (error) {
			console.error("[clipkeep] saving the recording failed:", error);
			tellAboutTrouble("notSaved");
			return { success: false, error: errorText(error) };
		}
	});
	ipcMain.handle("clipkeep:capture-area", async (_event, mode: CaptureMode) => {
		try {
			return await (mode === "record" ? startRecording("area") : takeScreenshot("area"));
		} catch (error) {
			return { success: false, error: errorText(error) };
		}
	});
	ipcMain.handle("clipkeep:countdown", () => getSettings().countdownSeconds);
	ipcMain.on("clipkeep:recording-trouble", (event, kind: RecordingTrouble) => {
		if (event.sender === host.peekRecorder()?.webContents) tellAboutTrouble(kind);
	});
	ipcMain.on("clipkeep:recorder-state", (event, state: RecorderState) => {
		if (event.sender !== host.peekRecorder()?.webContents) return;
		if (state.starting === true && !starting) startingAt = Date.now();
		starting = state.starting === true;
		saving = state.saving === true;
		if (!starting) putBarBack();
	});

	ipcMain.handle("clipkeep:overlay-init", (event) => selectors.get(event.sender.id)?.given ?? null);
	ipcMain.on("clipkeep:overlay-drawn", (event) => selectors.get(event.sender.id)?.drawn());
	ipcMain.on("clipkeep:overlay-done", (event, rect: Rect | null) => {
		const init = selectors.get(event.sender.id)?.init;
		if (!init) return;
		finishPicking?.(event.sender.id, rect ? clampRect(rect, init) : null);
	});
	ipcMain.on("clipkeep:overlay-cancel", () => finishPicking?.(null, null));

	ipcMain.handle("clipkeep:popup-data", () => popupData);
	ipcMain.on("clipkeep:popup-close", () => closePopup());

	ipcMain.handle("clipkeep:open-library", (_event, view: unknown) =>
		openLibrary(view === "settings" ? "settings" : "captures"),
	);
	ipcMain.on("clipkeep:quit", () => app.quit());
	ipcMain.handle("clipkeep:list-library", () => {
		void tidyWebcamVideos();
		return listLibrary();
	});
	ipcMain.handle("clipkeep:open-library-dir", async () => {
		await fs.mkdir(getLibraryDir(), { recursive: true });
		await shell.openPath(getLibraryDir());
	});

	handleFile("clipkeep:edit-item", async (filePath) => {
		if (isImageFile(filePath)) {
			openAnnotator(filePath);
			return { success: true };
		}
		if (recording) return { success: false, error: say("capture.stopFirst") };
		return { success: await host.openInEditor(filePath) };
	});
	handleFile("clipkeep:open-item", async (filePath) => {
		const error = await shell.openPath(path.normalize(filePath));
		return error ? { success: false, error } : { success: true };
	});
	handleFile("clipkeep:copy-item", async (filePath) =>
		(await copyFileToClipboard(filePath))
			? { success: true }
			: { success: false, error: say("capture.fileNotCopied") },
	);
	handleFile("clipkeep:reveal-item", async (filePath) => {
		shell.showItemInFolder(path.normalize(filePath));
		return { success: true };
	});
	handleFile("clipkeep:trash-item", async (filePath) => {
		const result = await trashItem(filePath);
		if (result.success) forgetUpload(filePath);
		notifyLibrary();
		return result;
	});
	handleFile("clipkeep:keep-item", async (filePath, keep) => {
		if (!keepCapture(filePath, keep !== false))
			return { success: false, error: say("capture.stays") };
		notifyLibrary();
		return { success: true };
	});
	ipcMain.handle("clipkeep:rename-item", async (_event, filePath: string, name: string) => {
		try {
			const result = await renameItem(filePath, name);
			if (result.path) moveUpload(filePath, result.path);
			// A window it is open in follows, or saving there would leave this file as it was.
			for (const entry of annotators.values()) {
				if (result.path && path.resolve(entry.path) === path.resolve(filePath)) {
					entry.path = result.path;
				}
			}
			notifyLibrary();
			return result;
		} catch (error) {
			return { success: false, error: errorText(error) };
		}
	});
	handleFile(
		"clipkeep:upload-step",
		async (filePath, step) => {
			const wanted = step as UploadStep;
			if (wanted === "upload") {
				if (!isConnected()) return { success: false, error: say("drive.off") };
				await upload(filePath);
				return { success: true };
			}
			if (wanted === "cancel") {
				forgetUpload(filePath);
				return { success: true };
			}
			const link = uploadedLink(filePath);
			if (!link) return { success: false, error: say("drive.failed") };
			if (wanted === "open") await shell.openExternal(link);
			else await clipboard.writeText(link);
			return { success: true };
		},
		isUploadable,
	);
	ipcMain.handle("clipkeep:drive-state", () => driveState());
	ipcMain.handle("clipkeep:drive-step", async (_event, step: DriveStep) => {
		if (step === "connect") await connect();
		else if (step === "cancel") stopConnecting();
		else if (step === "disconnect") {
			await stopUploadingByItself();
			await disconnect();
		}
	});
	ipcMain.on("clipkeep:drag-item", (event, filePath: unknown) => {
		if (isLibraryFile(filePath)) event.sender.startDrag({ file: filePath, icon: DRAG_ICON });
	});

	ipcMain.handle("clipkeep:annotate-init", async (event) => {
		const entry = annotators.get(event.sender.id);
		if (!entry) return null;
		const data = await fs.readFile(entry.path);
		return {
			path: entry.path,
			name: path.parse(entry.path).name,
			data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
		};
	});
	ipcMain.handle("clipkeep:add-screenshot", async (event): Promise<AddedScreenshot> => {
		const win = BrowserWindow.fromWebContents(event.sender);
		return alive(win) ? addScreenshot(win) : { success: false };
	});
	ipcMain.on("clipkeep:annotate-dirty", (event, dirty: boolean) => {
		const entry = annotators.get(event.sender.id);
		if (entry) entry.dirty = dirty === true;
	});
	ipcMain.handle(
		"clipkeep:save-image",
		async (event, png: ArrayBuffer, asCopy: boolean): Promise<ActionResult> => {
			const entry = annotators.get(event.sender.id);
			if (!entry) return { success: false, error: say("annotate.noLongerOpen") };
			try {
				const { dir, name, ext } = path.parse(entry.path);
				const data = Buffer.from(png);
				let warning: string | undefined;
				if (asCopy) {
					const isOurs = isKept(entry.path) !== null;
					entry.path = await saveNew(dir, `${name} edited`, ".png", data);
					if (isOurs) noteCapture(entry.path);
				} else {
					const there = await fs.stat(entry.path).catch(() => null);
					if (!there) {
						warning = say("annotate.originalGone");
					}
					if (isUploading(entry.path)) forgetUpload(entry.path);
					await writeWhole(entry.path, ext.toLowerCase() === ".png" ? data : toJpeg(data));
					// What is in Drive is the picture from before.
					forgetUpload(entry.path);
				}
				notifyLibrary();
				// Until now the clipboard held the unedited picture, without its blurs.
				const copied = getSettings().copyToClipboard && (await tryToCopy(data));
				return { success: true, path: entry.path, copied, warning };
			} catch (error) {
				return { success: false, error: errorText(error) };
			}
		},
	);
	ipcMain.handle("clipkeep:copy-image", async (_event, png: ArrayBuffer): Promise<ActionResult> => {
		return (await tryToCopy(Buffer.from(png)))
			? { success: true }
			: { success: false, error: say("annotate.notCopied") };
	});

	ipcMain.handle("clipkeep:get-settings", () => settingsPayload());
	ipcMain.on("clipkeep:pause-hotkeys", (event, paused: boolean) => {
		if (!alive(library) || event.sender !== library.webContents) return;
		if (hotkeysPaused === (paused === true)) return;
		hotkeysPaused = paused === true;
		registerHotkeys();
	});
	ipcMain.handle("clipkeep:update-settings", async (_event, patch: Partial<ClipKeepSettings>) => {
		// The folder is only ever changed through the system folder picker below.
		const { libraryDir: _dir, extensionSeen: _seen, ...safe } = patch ?? {};
		const isAboutOldOnes =
			"removeRecordingsAfterDays" in safe ||
			"removeScreenshotsAfterDays" in safe ||
			"removeForGood" in safe;
		if (isAboutOldOnes && !(await mayRemoveOld(safe))) return settingsPayload();
		const payload = await applySettings(safe);
		if (isAboutOldOnes) {
			notifyLibrary();
			void removeOldCaptures(cleanupHost);
		}
		return payload;
	});
	ipcMain.handle("clipkeep:choose-library-dir", async () => {
		const result = await dialog.showOpenDialog({
			title: say("capture.chooseFolder"),
			defaultPath: getLibraryDir(),
			properties: ["openDirectory", "createDirectory"],
		});
		if (!result.canceled && result.filePaths[0]) {
			await applySettings({ libraryDir: result.filePaths[0] });
			notifyLibrary();
		}
		return settingsPayload();
	});

	ipcMain.handle(
		"clipkeep:extension-setup",
		async (_event, step: ExtensionSetupStep): Promise<ActionResult> => {
			if (step === "show") shell.showItemInFolder(extensionFolder());
			else if (step === "folder") await clipboard.writeText(extensionFolder());
			else if (step === "chromeAddress") await clipboard.writeText("chrome://extensions");
			else if (step === "edgeAddress") await clipboard.writeText("edge://extensions");
			else return { success: false, error: "Unknown step" };
			return { success: true };
		},
	);

	ipcMain.handle("clipkeep:open-keyboard-settings", async () => {
		if (process.platform === "win32") {
			await shell.openExternal("ms-settings:easeofaccess-keyboard");
		}
	});
	ipcMain.handle("clipkeep:update-step", (_event, step: UpdateStep) => updateStep(step));
	ipcMain.on("clipkeep:note-export", (event, step: ExportStep, detail: string) =>
		noteExport(event.sender, String(step), String(detail)),
	);
	ipcMain.handle("clipkeep:open-log", async (): Promise<ActionResult> => {
		const error = await openLog();
		return error ? { success: false, error } : { success: true };
	});
	ipcMain.handle("clipkeep:save-log", async (): Promise<ActionResult> => {
		try {
			const saved = await saveLogCopy();
			return saved ? { success: true, path: saved } : { success: false };
		} catch (error) {
			return { success: false, error: errorText(error) };
		}
	});

	installExtensionFolder().then(
		() => {
			extensionReady = true;
			settingsChanged();
		},
		(error) => log("WARN", "browser", "The browser extension couldn't be put in place:", error),
	);
	startWindowsApi();
	registerHotkeys();
	setInterval(keepPrintScreen, 2000);
	void lookAtWindowsSwitch();
	startMeasuring(() => recording);
	noteSettings("In use", getSettings());
	void fs
		.mkdir(getLibraryDir(), { recursive: true })
		.then(() => noteFreeSpace("The library's drive", getLibraryDir()));
	screen.on("display-added", screensChanged);
	screen.on("display-removed", screensChanged);
	screen.on("display-metrics-changed", screensChanged);
	// After the recorder bar, which is what the person is waiting for at the start.
	prepareSelectors(2000);
	guardQuit();
	startUpdates({
		changed: settingsChanged,
		isBusy: () => recording || isSaving(),
		show: () => openLibrary("settings"),
	});
	startDrive(
		() => {
			for (const win of BrowserWindow.getAllWindows()) {
				if (alive(win)) win.webContents.send("clipkeep:drive-changed");
			}
		},
		() => void stopUploadingByItself(),
	);
	void recoverEarlierRecordings();
	startCleanup(cleanupHost);
}

/** The language is chosen in a window, and the others follow. This is for what comes from here. */
export function languageChanged(language: string) {
	updateSettings({ language }).catch((error) =>
		log("WARN", "settings", "The language wasn't kept:", error),
	);
	settingsChanged();
	if (alive(library)) library.setTitle(say("library.windowTitle"));
}
