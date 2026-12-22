import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect, test } from "@playwright/test";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");

// A new profile matters: Chromium only looks for a spelling dictionary when it has none.
test("opens no network connection on a first start", async () => {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "clipkeep-offline-"));
	const logFile = path.join(folder, "net.json");
	const app = await electron.launch({
		args: [
			path.join(ROOT, "dist-electron/main.js"),
			"--no-sandbox",
			`--user-data-dir=${path.join(folder, "profile")}`,
			`--log-net-log=${logFile}`,
		],
		env: { ...(process.env as Record<string, string>), HEADLESS: "true" },
	});
	await app.firstWindow();
	await new Promise((resolve) => setTimeout(resolve, 5000));
	await app.close();

	const log = JSON.parse(fs.readFileSync(logFile, "utf8"));
	const type = log.constants.logEventTypes.TCP_CONNECT_ATTEMPT;
	expect(type).toBeDefined();
	expect(log.events.length).toBeGreaterThan(0);
	expect(log.events.filter((event: { type: number }) => event.type === type)).toEqual([]);
});
