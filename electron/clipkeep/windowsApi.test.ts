import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: {}, nativeImage: {}, screen: {} }));
vi.mock("./log", () => ({ log: () => undefined }));

import { bitmapInfo, makeOpaque } from "./windowsApi";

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
