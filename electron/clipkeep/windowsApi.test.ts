import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: {}, nativeImage: {}, screen: {} }));
vi.mock("./log", () => ({ log: () => undefined }));

import { bitmapInfo, makeOpaque, stayOnTop, suitsWindowsRecorder } from "./windowsApi";

describe("a picture from Windows", () => {
	it("is asked for with 32 bits a pixel and the top row first", () => {
		const info = bitmapInfo(1920, 1080);
		expect(info.readUInt32LE(0)).toBe(40);
		expect(info.readInt32LE(4)).toBe(1920);
		expect(info.readInt32LE(8)).toBe(-1080);
		expect(info.readUInt16LE(12)).toBe(1);
		expect(info.readUInt16LE(14)).toBe(32);
	});

	it("is made opaque, and its colours stay as they are", () => {
		const pixels = Buffer.from([1, 2, 3, 0, 250, 251, 252, 0]);
		expect(makeOpaque(pixels)).toBe(true);
		expect([...pixels]).toEqual([1, 2, 3, 255, 250, 251, 252, 255]);
	});

	it("doesn't count when it is all black", () => {
		expect(makeOpaque(Buffer.alloc(16))).toBe(false);
	});
});

describe("the size of a window to record", () => {
	it("is one that the Windows recorder can take", () => {
		const suits = (width: number, height: number) => suitsWindowsRecorder({ width, height });
		expect(suits(1920, 1030)).toBe(true);
		expect(suits(4096, 2160)).toBe(true);
		for (const [width, height] of [
			[601, 400],
			[600, 401],
			[1919, 1030],
			[182, 26],
			[0, 0],
			[4100, 2160],
		]) {
			expect(suits(width, height), `${width}x${height}`).toBe(false);
		}
	});
});

describe("a small window", () => {
	const { platform } = process;
	afterEach(() => void Object.defineProperty(process, "platform", { value: platform }));

	it("is raised again each time it shows, at a level that doesn't follow the taskbar", () => {
		Object.defineProperty(process, "platform", { value: "win32" });
		const setAlwaysOnTop = vi.fn();
		const win = Object.assign(new EventEmitter(), { setAlwaysOnTop });
		stayOnTop(win as never, "saved-popup");
		win.emit("show");
		// Electron puts these right behind the taskbar.
		const behind = ["floating", "torn-off-menu", "modal-panel", "main-menu", "status"];
		expect(setAlwaysOnTop).toHaveBeenCalledTimes(2);
		for (const [onTop, level] of setAlwaysOnTop.mock.calls) {
			expect(onTop).toBe(true);
			expect(behind).not.toContain(level ?? "floating");
		}
	});
});
