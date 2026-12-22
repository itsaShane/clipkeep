import { createHash } from "node:crypto";
import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: {} }));
vi.mock("./log", () => ({ log: () => undefined }));

const { EXTENSION_ID, HOST_NAME, hostManifest } = await import("./browser");

describe("the link with the browser extension", () => {
	it("only lets our own extension in", () => {
		const { key } = JSON.parse(fs.readFileSync("extension/manifest.json", "utf8"));
		// This is how the browser works out an extension's ID from its key.
		const id = createHash("sha256")
			.update(Buffer.from(key, "base64"))
			.digest("hex")
			.slice(0, 32)
			.replace(/./g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)));
		expect(EXTENSION_ID).toBe(id);
		expect(hostManifest("x").allowed_origins).toEqual([`chrome-extension://${id}/`]);
	});

	it("uses one name everywhere", () => {
		for (const file of ["extension/background.js", "scripts/installer.nsh"]) {
			expect(fs.readFileSync(file, "utf8")).toContain(HOST_NAME);
		}
	});
});
