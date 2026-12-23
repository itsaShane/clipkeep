import fs from "node:fs";
import path from "node:path";
import {
	app,
	type BrowserWindow,
	type Display,
	type NativeImage,
	nativeImage,
	type Rectangle,
	type Size,
	screen,
} from "electron";
import { log } from "./log";

/**
 * Four things Electron can't do well on Windows, asked of Windows itself through Koffi:
 *
 * - Take a picture of a screen. `desktopCapturer` starts the graphics card's screen duplication
 *   anew for each picture, which can take more than a second.
 * - Tell whether a window really is on top. `isAlwaysOnTop` only says what was asked for.
 * - Tell whether ClipKeep still has the Print Screen key. Windows can take it away without a word,
 *   and `globalShortcut.isRegistered` only looks at Electron's own list.
 * - Open another app's window that is minimised. There is nothing of it to record until then.
 * - Tell how large a window is before recording it. The Windows recorder can't take every size.
 *
 * Without it, or after it went wrong, ClipKeep does what it can in Electron's own way.
 */
interface WindowsApi {
	/** The exact place of the screen that shows this area, in real pixels. */
	monitorAt: (area: Rectangle) => Rectangle;
	picture: (area: Rectangle) => Buffer;
	keyIsFree: (key: number) => boolean;
	isTopmost: (window: bigint) => boolean;
	isMinimised: (window: bigint) => boolean;
	/** What there is to see of a window, in real pixels, or null if there is no telling. */
	sizeOf: (window: bigint) => Size | null;
	/** Asks the window to open again, as large as it was. */
	restore: (window: bigint) => void;
}

type NativeFunction = (...args: unknown[]) => number | bigint;
interface Koffi {
	load: (library: string) => {
		func: (name: string, result: string, args: string[]) => NativeFunction;
	};
}

const MODULE = "koffi-3.5.1.node";
const VK_SNAPSHOT = 0x2c;
const SRCCOPY = 0x00cc0020;
const MONITOR_DEFAULTTONEAREST = 2;
const GWL_EXSTYLE = -20;
const WS_EX_TOPMOST = 0x8;
const SW_RESTORE = 9;
const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
/** How long another app gets to open its window, and Windows to draw it opening. */
const OPENING_MS = 2000;
const OPENED_MS = 400;
/** Any number an app may use for its own hotkeys, up to 0xBFFF, that Chromium won't get to. */
const HOTKEY_ID = 0xb0c1;

let api: WindowsApi | null = null;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The start of a BITMAPINFO for 32 bits a pixel, with the top row first. */
export function bitmapInfo(width: number, height: number): Buffer {
	const info = Buffer.alloc(64);
	info.writeUInt32LE(40, 0);
	info.writeInt32LE(width, 4);
	info.writeInt32LE(-height, 8);
	info.writeUInt16LE(1, 12);
	info.writeUInt16LE(32, 14);
	return info;
}

/** Windows leaves the fourth byte at 0, which an image takes for see-through. False if all black. */
export function makeOpaque(pixels: Buffer): boolean {
	const values = new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.length / 4);
	let seen = 0;
	for (let i = 0; i < values.length; i++) {
		seen |= values[i];
		values[i] |= 0xff000000;
	}
	return (seen & 0xffffff) !== 0;
}

function load(): WindowsApi {
	const folder = app.isPackaged
		? path.join(process.resourcesPath, "electron", "native", "bin", "win32-x64")
		: path.join(app.getAppPath(), "electron", "native", "bin", "win32-x64");
	const loaded = { exports: {} };
	process.dlopen(loaded, path.join(folder, MODULE));
	const koffi = loaded.exports as Koffi;
	const user32 = koffi.load("user32.dll");
	const gdi32 = koffi.load("gdi32.dll");
	const dwmapi = koffi.load("dwmapi.dll");
	const handle = "intptr_t";
	const getDC = user32.func("GetDC", handle, [handle]);
	const releaseDC = user32.func("ReleaseDC", "int", [handle, handle]);
	const registerHotKey = user32.func("RegisterHotKey", "int", [handle, "int", "uint", "uint"]);
	const unregisterHotKey = user32.func("UnregisterHotKey", "int", [handle, "int"]);
	const getWindowLong = user32.func("GetWindowLongPtrW", handle, [handle, "int"]);
	const isIconic = user32.func("IsIconic", "int", [handle]);
	const getWindowAttribute = dwmapi.func("DwmGetWindowAttribute", "int", [
		handle,
		"uint",
		"void *",
		"uint",
	]);
	const showWindowAsync = user32.func("ShowWindowAsync", "int", [handle, "int"]);
	const monitorFromRect = user32.func("MonitorFromRect", handle, ["void *", "uint"]);
	const getMonitorInfo = user32.func("GetMonitorInfoW", "int", [handle, "void *"]);
	const createDC = gdi32.func("CreateCompatibleDC", handle, [handle]);
	const deleteDC = gdi32.func("DeleteDC", "int", [handle]);
	const createBitmap = gdi32.func("CreateCompatibleBitmap", handle, [handle, "int", "int"]);
	const selectObject = gdi32.func("SelectObject", handle, [handle, handle]);
	const deleteObject = gdi32.func("DeleteObject", "int", [handle]);
	const bitBlt = gdi32.func("BitBlt", "int", [
		handle,
		"int",
		"int",
		"int",
		"int",
		handle,
		"int",
		"int",
		"uint32_t",
	]);
	const getDIBits = gdi32.func("GetDIBits", "int", [
		handle,
		handle,
		"uint",
		"uint",
		"void *",
		"void *",
		"uint",
	]);

	return {
		monitorAt({ x, y, width, height }) {
			const rect = Buffer.alloc(16);
			[x, y, x + width, y + height].forEach((edge, i) => rect.writeInt32LE(edge, i * 4));
			const info = Buffer.alloc(40);
			info.writeUInt32LE(info.length, 0);
			const monitor = monitorFromRect(rect, MONITOR_DEFAULTTONEAREST);
			if (!monitor || !getMonitorInfo(monitor, info)) throw new Error("There is no such screen");
			const [left, top, right, bottom] = [4, 8, 12, 16].map((at) => info.readInt32LE(at));
			return { x: left, y: top, width: right - left, height: bottom - top };
		},
		picture({ x, y, width, height }) {
			const desktop = getDC(0);
			if (!desktop) throw new Error("GetDC failed");
			const memory = createDC(desktop);
			const bitmap = memory ? createBitmap(desktop, width, height) : 0;
			try {
				if (!bitmap) throw new Error("There is no room for the picture");
				const before = selectObject(memory, bitmap);
				const copied = bitBlt(memory, 0, 0, width, height, desktop, x, y, SRCCOPY);
				// GetDIBits needs the bitmap not to be in use.
				selectObject(memory, before);
				if (!copied) throw new Error("BitBlt failed");
				const pixels = Buffer.alloc(width * height * 4);
				const rows = getDIBits(memory, bitmap, 0, height, pixels, bitmapInfo(width, height), 0);
				if (Number(rows) !== height) throw new Error("GetDIBits failed");
				return pixels;
			} finally {
				if (bitmap) deleteObject(bitmap);
				if (memory) deleteDC(memory);
				releaseDC(0, desktop);
			}
		},
		keyIsFree(key) {
			if (!registerHotKey(0, HOTKEY_ID, 0, key)) return false;
			unregisterHotKey(0, HOTKEY_ID);
			return true;
		},
		isTopmost: (window) => (Number(getWindowLong(window, GWL_EXSTYLE)) & WS_EX_TOPMOST) !== 0,
		isMinimised: (window) => Boolean(isIconic(window)),
		sizeOf(window) {
			const rect = Buffer.alloc(16);
			// GetWindowRect would count the border that can't be seen, which isn't recorded either.
			if (getWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, rect, rect.length)) return null;
			const [left, top, right, bottom] = [0, 4, 8, 12].map((at) => rect.readInt32LE(at));
			return { width: right - left, height: bottom - top };
		},
		restore: (window) => void showWindowAsync(window, SW_RESTORE),
	};
}

/**
 * Tries everything once at the start. A mistake in calling Windows can end the app, which no
 * `catch` can stop, so a note on the disk says that a try is under way. If the note is still there
 * the next time, this version leaves it at Electron's own way.
 */
export function startWindowsApi() {
	if (process.platform !== "win32" || process.arch !== "x64") return;
	const note = path.join(app.getPath("userData"), "windows-api-try");
	try {
		const failed = fs.existsSync(note) && fs.readFileSync(note, "utf-8") === app.getVersion();
		if (failed) {
			log("WARN", "windows", "Calling Windows directly ended the app before, so it isn't used");
			return;
		}
		fs.writeFileSync(note, app.getVersion());
		const startedAt = Date.now();
		const loaded = load();
		loaded.picture({
			...loaded.monitorAt({ x: 0, y: 0, width: 8, height: 8 }),
			width: 8,
			height: 8,
		});
		loaded.keyIsFree(VK_SNAPSHOT);
		loaded.isTopmost(0n);
		loaded.isMinimised(0n);
		loaded.sizeOf(0n);
		loaded.restore(0n);
		api = loaded;
		fs.rmSync(note);
		log("INFO", "windows", `Ready to call Windows directly after ${Date.now() - startedAt} ms`);
	} catch (error) {
		log("WARN", "windows", "Windows can't be called directly:", error);
		fs.rmSync(note, { force: true });
	}
}

/** A picture of one screen, or null if it has to be taken in Electron's own way. */
export function quickPicture(display: Display): NativeImage | null {
	if (!api) return null;
	try {
		// Converting can be a pixel off with a scale such as 125%, so Windows has the last word.
		const area = api.monitorAt(screen.dipToScreenRect(null, display.bounds));
		const pixels = api.picture(area);
		// Some protected or remote screens come out black. The other way may still see them.
		if (!makeOpaque(pixels)) throw new Error("The picture is black");
		return nativeImage.createFromBitmap(pixels, { width: area.width, height: area.height });
	} catch (error) {
		log("WARN", "windows", "The quick way to take a picture of the screen failed:", error);
		return null;
	}
}

/** Whether nobody has the Print Screen key, not even ClipKeep. Null if there is no telling. */
export function printScreenIsFree(): boolean | null {
	try {
		return api ? api.keyIsFree(VK_SNAPSHOT) : null;
	} catch {
		return null;
	}
}

/**
 * Whether the Windows recorder can take a window of this size. Of an odd one it would record
 * nothing but black, without an error. The encoder refuses very small and very large ones.
 */
export function suitsWindowsRecorder({ width, height }: Size): boolean {
	return [width, height].every((side) => side % 2 === 0 && side >= 48 && side <= 4096);
}

/** Opens a window that is about to be recorded, and tells whether the Windows recorder can do it. */
export async function openForRecording(
	handle: string | undefined,
): Promise<"ready" | "minimised" | "unsuitable"> {
	if (!api || !handle) return "ready";
	try {
		const window = BigInt(handle);
		const wasMinimised = api.isMinimised(window);
		if (wasMinimised) {
			api.restore(window);
			const giveUpAt = Date.now() + OPENING_MS;
			while (api.isMinimised(window) && Date.now() < giveUpAt) await wait(50);
			if (api.isMinimised(window)) {
				log("WARN", "windows", "The window to record is minimised and doesn't open");
				return "minimised";
			}
			await wait(OPENED_MS);
		}
		const size = api.sizeOf(window);
		const before = wasMinimised ? ", opened first because it was minimised" : "";
		const text = size ? `${size.width}x${size.height}` : "of an unknown size";
		log("INFO", "windows", `The window to record is ${text}${before}`);
		if (size && !suitsWindowsRecorder(size)) return "unsuitable";
	} catch (error) {
		log("WARN", "windows", "Can't look at the window to record:", error);
	}
	return "ready";
}

/**
 * Keeps a small window above the others. Electron puts a window that is only `alwaysOnTop` right
 * behind the Windows taskbar. When a full-screen window has pushed the taskbar down, that takes
 * the window down with it, out of sight. This level doesn't look at the taskbar.
 */
export function stayOnTop(win: BrowserWindow, name: string) {
	if (process.platform !== "win32") return;
	const raise = () => win.setAlwaysOnTop(true, "pop-up-menu");
	raise();
	win.on("show", () => {
		raise();
		if (!api) return;
		try {
			const onTop = api.isTopmost(win.getNativeWindowHandle().readBigInt64LE());
			if (!onTop) log("WARN", name, "Shown, but not above the other windows");
		} catch (error) {
			log("WARN", "windows", "Can't tell whether a window is on top:", error);
		}
	});
}
