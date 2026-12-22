import { execFile } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { app } from "electron";
import { HOTKEY_ACTIONS, type HotkeyAction, isVersion } from "../../src/clipkeep/settings";
import { log } from "./log";

/**
 * Lets the ClipKeep browser extension press the app's own capture buttons.
 *
 * The browser starts native-host/host.cjs, which talks to this app over a local pipe. The browser
 * only does that for the one extension named in the file written here, so web pages and other
 * extensions can't, and a request can only name an action: no paths, no text.
 */

/** Follows from "key" in extension/manifest.json, so it is the same on every computer. */
export const EXTENSION_ID = "dagnabhaneanobhpmchinepcdabckbdm";
export const HOST_NAME = "com.clipkeep.app";

export type BrowserAction = HotkeyAction | "stop" | "status";
export interface BrowserReply {
	success: boolean;
	state?: "idle" | "starting" | "recording";
	error?: string;
}

const isBrowserAction = (value: unknown): value is BrowserAction =>
	value === "stop" || value === "status" || HOTKEY_ACTIONS.includes(value as HotkeyAction);

export const hostManifest = (hostPath: string) => ({
	name: HOST_NAME,
	description: "Starts ClipKeep recordings and screenshots from the browser",
	path: hostPath,
	type: "stdio",
	allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
});

// scripts/installer.nsh removes the same keys.
const WINDOWS_KEYS = [
	"HKCU\\Software\\Google\\Chrome",
	"HKCU\\Software\\Microsoft\\Edge",
	"HKCU\\Software\\BraveSoftware\\Brave-Browser",
];
const MAC_FOLDERS = ["Google/Chrome", "Microsoft Edge", "BraveSoftware/Brave-Browser", "Chromium"];

/** Tell the browsers on this computer where to find the installed app. Needs no admin rights. */
async function registerWithBrowsers() {
	const folder = path.join(process.resourcesPath, "native-host");
	if (process.platform === "win32") {
		const file = path.join(app.getPath("userData"), `${HOST_NAME}.json`);
		const manifest = hostManifest(path.join(folder, "clipkeep-host.bat"));
		await fs.promises.writeFile(file, JSON.stringify(manifest, null, "\t"));
		const reg = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
		for (const browser of WINDOWS_KEYS) {
			const key = `${browser}\\NativeMessagingHosts\\${HOST_NAME}`;
			await promisify(execFile)(reg, ["add", key, "/ve", "/t", "REG_SZ", "/d", file, "/f"], {
				windowsHide: true,
			});
		}
	} else if (process.platform === "darwin") {
		const support = path.join(os.homedir(), "Library", "Application Support");
		const manifest = hostManifest(path.join(folder, "clipkeep-host.sh"));
		for (const browser of MAC_FOLDERS) {
			if (!fs.existsSync(path.join(support, browser))) continue;
			const hosts = path.join(support, browser, "NativeMessagingHosts");
			await fs.promises.mkdir(hosts, { recursive: true });
			await fs.promises.writeFile(
				path.join(hosts, `${HOST_NAME}.json`),
				JSON.stringify(manifest, null, "\t"),
			);
		}
	}
}

export const extensionFolder = () => path.join(app.getPath("userData"), "extension");

/**
 * Keep a copy of the extension that came with the app in a folder that stays put. The browser
 * loads it from there and reads it again at every start, so updating ClipKeep updates it too.
 */
export async function installExtensionFolder(
	source = app.isPackaged
		? path.join(process.resourcesPath, "extension")
		: path.join(process.env.APP_ROOT ?? "", "extension"),
	target = extensionFolder(),
): Promise<void> {
	const names = (await fs.promises.readdir(source, { recursive: true })).sort();
	// The manifest goes last: its version number is what says the new files are all there.
	names.sort((a, b) => Number(a === "manifest.json") - Number(b === "manifest.json"));
	for (const name of names) {
		const from = path.join(source, name);
		const to = path.join(target, name);
		if ((await fs.promises.stat(from)).isDirectory()) continue;
		const data = await fs.promises.readFile(from);
		const current = await fs.promises.readFile(to).catch(() => null);
		if (current?.equals(data)) continue;
		await fs.promises.mkdir(path.dirname(to), { recursive: true });
		await fs.promises.writeFile(to, data);
	}
}

/** Listen for the extension's requests until the app quits. */
export async function startBrowserBridge(
	handle: (action: BrowserAction) => BrowserReply,
	onSeen: (version: string) => void,
) {
	const userData = app.getPath("userData");
	const infoFile = path.join(userData, "bridge.json");
	const token = randomBytes(24);
	const address =
		process.platform === "win32"
			? `\\\\.\\pipe\\clipkeep-${randomBytes(16).toString("hex")}`
			: path.join(userData, "bridge.sock");

	const server = net.createServer((socket) => {
		let text = "";
		socket.setEncoding("utf8");
		socket.setTimeout(5000, () => socket.destroy());
		socket.on("error", () => undefined);
		socket.on("data", (chunk) => {
			text += chunk;
			if (text.length > 1024) {
				socket.destroy();
				return;
			}
			if (!text.includes("\n")) return;
			socket.removeAllListeners("data");
			let request: { token?: unknown; action?: unknown; version?: unknown };
			try {
				request = JSON.parse(text) ?? {};
			} catch {
				socket.destroy();
				return;
			}
			const given = Buffer.from(String(request.token), "hex");
			if (given.length !== token.length || !timingSafeEqual(given, token)) {
				socket.destroy();
				return;
			}
			if (isVersion(request.version)) onSeen(request.version);
			const reply = isBrowserAction(request.action)
				? handle(request.action)
				: { success: false, error: "This ClipKeep is older than the extension. Update it first." };
			socket.end(JSON.stringify(reply));
		});
	});
	server.on("error", (error) => log("WARN", "browser", "The extension link stopped:", error));

	// Only one copy of the app runs at a time, so a socket left here is from a run that crashed.
	if (process.platform !== "win32") fs.rmSync(address, { force: true });
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(address, resolve);
	});
	fs.writeFileSync(infoFile, JSON.stringify({ address, token: token.toString("hex") }), {
		mode: 0o600,
	});
	app.on("will-quit", () => {
		server.close();
		fs.rmSync(infoFile, { force: true });
	});

	if (app.isPackaged) await registerWithBrowsers();
}
