import { describe, expect, it } from "vitest";
import { Approvals, isInside, isOnThisComputer, pathOf } from "./access";

describe("isInside", () => {
	it("knows a folder and what is in it", () => {
		expect(isInside("/library", "/library", "linux")).toBe(true);
		expect(isInside("/library/a/b.mp4", "/library", "linux")).toBe(true);
		expect(isInside("/anything", "/", "linux")).toBe(true);
	});

	it("isn't fooled by similar names or steps back up", () => {
		expect(isInside("/library-old/a.mp4", "/library", "linux")).toBe(false);
		expect(isInside("/library/../secret.txt", "/library", "linux")).toBe(false);
	});

	it("ignores capitals and slashes on Windows", () => {
		expect(isInside("c:/Videos/clip.mp4", "C:\\videos", "win32")).toBe(true);
		expect(isInside("C:\\videos\\..\\clip.mp4", "C:\\videos", "win32")).toBe(false);
	});
});

describe("isOnThisComputer", () => {
	it("accepts full paths on a drive", () => {
		expect(isOnThisComputer("C:\\videos\\clip.mp4", "win32")).toBe(true);
		expect(isOnThisComputer("d:/clip.mp4", "win32")).toBe(true);
		expect(isOnThisComputer("/home/clip.mp4", "linux")).toBe(true);
	});

	it("refuses anything else", () => {
		for (const value of [
			"\\\\server\\a.mp4",
			"//server/a.mp4",
			"/\\server\\a.mp4",
			"\\\\?\\UNC\\s\\a",
			"a.mp4",
		]) {
			expect(isOnThisComputer(value, "win32"), value).toBe(false);
		}
		expect(isOnThisComputer("//server/a.mp4", "linux")).toBe(false);
		expect(isOnThisComputer("a.mp4", "linux")).toBe(false);
	});
});

describe("pathOf", () => {
	it("turns an address into a path", () => {
		expect(pathOf("file:///C:/My%20videos/a.mp4", "win32")).toBe("C:\\My videos\\a.mp4");
		expect(pathOf("file:///home/a%20b.mp4", "linux")).toBe("/home/a b.mp4");
	});

	it("gives nothing for an address that has no path", () => {
		expect(pathOf("https://example.com/a.mp4", "linux")).toBeNull();
		expect(pathOf("file:///no-drive/a.mp4", "win32")).toBeNull();
		expect(pathOf("nonsense", "linux")).toBeNull();
	});
});

describe("Approvals", () => {
	it("finds a file however its path is written", () => {
		const approvals = new Approvals("win32");
		approvals.add("C:\\Videos\\Clip.mp4");
		expect(approvals.has("c:/videos/clip.mp4")).toBe(true);
		expect(approvals.has("C:\\Videos\\Other.mp4")).toBe(false);
		approvals.delete("C:\\videos\\clip.mp4");
		expect(approvals.has("C:\\Videos\\Clip.mp4")).toBe(false);
	});
});
