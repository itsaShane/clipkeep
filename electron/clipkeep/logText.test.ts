import { describe, expect, it } from "vitest";
import { cleanLogText, failureReason, formatLogEntry, memoryLine } from "./logText";

describe("cleanLogText", () => {
	const windows = "C:\\Users\\Mary Byrne";

	it("hides the home folder however the path is written", () => {
		for (const path of [
			"C:\\Users\\Mary Byrne\\Videos\\a.mp4",
			"C:\\\\Users\\\\Mary Byrne\\\\Videos\\\\a.mp4",
			"c:/users/mary byrne/Videos/a.mp4",
			"file:///C:/Users/Mary%20Byrne/Videos/a.mp4",
		]) {
			const cleaned = cleanLogText(`could not open ${path}`, windows);
			expect(cleaned).not.toMatch(/mary/i);
			expect(cleaned).toContain("~");
			expect(cleaned).toContain("a.mp4");
		}
		expect(cleanLogText("at /Users/mary/Movies/a.mp4", "/Users/mary")).toBe("at ~/Movies/a.mp4");
	});

	it("leaves other people's similar folders and plain text alone", () => {
		expect(cleanLogText("/Users/mary-ann/x", "/Users/mary")).toBe("/Users/mary-ann/x");
		expect(cleanLogText("Invalid data: 5 bytes", "/Users/mary")).toBe("Invalid data: 5 bytes");
	});

	it("never keeps an embedded picture", () => {
		const cleaned = cleanLogText('img "data:image/png;base64,iVBORw0KGgo=" failed', "/Users/mary");
		expect(cleaned).toBe('img "data:(left out)" failed');
	});

	it("cuts very long entries", () => {
		expect(cleanLogText("x".repeat(50_000), "/Users/mary").length).toBeLessThan(6100);
	});
});

it("keeps a stack trace together as one entry", () => {
	const entry = formatLogEntry(new Date(2026, 0, 2, 3, 4, 5, 6), "WARN", "app", "Oops\n  at x\n");
	expect(entry).toMatch(
		/^2026-01-02 03:04:05\.006 [+-]\d\d:\d\d WARN {2}\[app\] Oops\n {6}at x\n$/,
	);
});

it("puts the biggest users of memory first", () => {
	const parts = [
		{ name: "main", mb: 100.4, cpu: 1 },
		{ name: "editor", mb: 300, cpu: 11.6 },
	];
	expect(memoryLine("now", parts, -20.2, 7.96, 16)).toBe(
		"Memory now: 400 MB in 2 processes (editor 300, main 100), -20 MB since the start, processor 13%, computer has 8.0 of 16 GB free",
	);
});

it("reports failures but not cancellations", () => {
	expect(failureReason({ success: false, error: "disk full" })).toBe("disk full");
	expect(failureReason({ ok: false, error: { code: "X", message: "no helper" } })).toBe(
		"no helper",
	);
	expect(failureReason({ success: false, canceled: true, message: "canceled" })).toBeNull();
	expect(failureReason({ success: false })).toBeNull();
	expect(failureReason({ success: true })).toBeNull();
	expect(failureReason(undefined)).toBeNull();
});
