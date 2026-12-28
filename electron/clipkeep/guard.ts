import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, ipcMain, type Session, type WebContents } from "electron";
import { isInside, pathOf } from "./access";
import { log } from "./log";

/**
 * A second line of defence around the app's own windows. They show only the app's own page, and
 * should something else ever run in one, it can't go anywhere, can't ask for what belongs to
 * another window, and can't open files the person didn't choose.
 *
 * Has to be loaded before anything that answers requests from windows.
 */

const APP_FOLDER = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = path.join(APP_FOLDER, "dist", "index.html");
const DEV_SERVER = process.env["VITE_DEV_SERVER_URL"];

/** What the app itself reads: its page, and what is installed beside it. */
const OWN_FOLDERS = process.defaultApp
	? [path.join(APP_FOLDER, "dist"), path.join(APP_FOLDER, "public")]
	: [
			path.join(APP_FOLDER, "dist"),
			...["wallpapers", "assets", "caption-assets"].map((name) =>
				path.join(process.resourcesPath, name),
			),
		];

/** Which kind of window each one is, or null for good once it shows anything else. */
const kinds = new WeakMap<WebContents, string | null>();

function kindOf(address: string): string | null {
	try {
		const { origin, searchParams } = new URL(address);
		const isOurs = DEV_SERVER
			? origin === new URL(DEV_SERVER).origin
			: address.startsWith("file:") && isSamePath(pathOf(address), PAGE);
		return isOurs ? (searchParams.get("windowType") ?? "") : null;
	} catch {
		return null;
	}
}
const isSamePath = (one: string | null, other: string) =>
	one !== null && isInside(one, other) && isInside(other, one);

const RECORDER = ["hud-overlay"];
const EDITOR = ["editor"];
const LIBRARY = ["library"];
const ANNOTATOR = ["annotate"];
/** Requests that only one kind of window has a reason to make. */
const ONLY_FROM: Record<string, string[]> = {
	"store-recorded-video": RECORDER,
	"store-recorded-session": RECORDER,
	"open-recording-stream": RECORDER,
	"append-recording-chunk": RECORDER,
	"close-recording-stream": RECORDER,
	"start-native-windows-recording": RECORDER,
	"start-native-mac-recording": RECORDER,
	"attach-native-webcam-recording": RECORDER,
	"set-recording-state": RECORDER,
	"pick-export-save-path": EDITOR,
	"write-export-to-path": EDITOR,
	"open-video-file-picker": EDITOR,
	"read-binary-file": EDITOR,
	"prepare-preview-audio-track": EDITOR,
	"reveal-in-folder": EDITOR,
	"save-project-file": EDITOR,
	"load-project-file": EDITOR,
	"load-project-file-from-path": EDITOR,
	"load-current-project-file": EDITOR,
	"project-dropped": EDITOR,
	"save-diagnostic": EDITOR,
	"clipkeep:update-settings": LIBRARY,
	"clipkeep:choose-library-dir": LIBRARY,
	"clipkeep:extension-setup": LIBRARY,
	"clipkeep:open-keyboard-settings": LIBRARY,
	"clipkeep:update-step": LIBRARY,
	"clipkeep:save-log": LIBRARY,
	"clipkeep:drive-step": LIBRARY,
	"clipkeep:keep-item": LIBRARY,
	"clipkeep:quit": LIBRARY,
	"open-source-selector": RECORDER,
	"source-selector-closed": RECORDER,
	"clipkeep:annotate-init": ANNOTATOR,
	"clipkeep:add-screenshot": ANNOTATOR,
	"clipkeep:save-image": ANNOTATOR,
	"clipkeep:copy-image": ANNOTATOR,
};

export const isEditor = (contents: WebContents) => kinds.get(contents) === "editor";

function isAllowed(channel: string, { sender, senderFrame }: Electron.IpcMainEvent): boolean;
function isAllowed(channel: string, event: Electron.IpcMainInvokeEvent): boolean;
function isAllowed(
	channel: string,
	{ sender, senderFrame }: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent,
) {
	const kind = kinds.get(sender);
	const only = ONLY_FROM[channel];
	// A window that is closing has no frame left.
	const isFrameInside = Boolean(senderFrame?.parent);
	if (typeof kind === "string" && !isFrameInside && (!only || only.includes(kind))) return true;
	log("WARN", "app", `Refused "${channel}" from ${kind ? `the ${kind} window` : "a window"}`);
	return false;
}

const answer = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, listener) =>
	answer(channel, (event, ...args) => {
		if (!isAllowed(channel, event)) throw new Error("This window can't ask for that");
		return listener(event, ...args);
	});
const listen = ipcMain.on.bind(ipcMain);
ipcMain.on = (channel: string, listener: Parameters<typeof ipcMain.on>[1]) =>
	listen(channel, (event, ...args) => {
		if (isAllowed(channel, event)) listener(event, ...args);
	});

app.on("web-contents-created", (_event, contents) => {
	// Only for pages that are really loaded: a page can change its own address without that.
	contents.on("did-navigate", (_e, address) => {
		const kind = kindOf(address);
		// Reloading keeps the kind. A window can't turn into another one.
		if (!kinds.has(contents)) kinds.set(contents, kind);
		else if (kinds.get(contents) !== kind) kinds.set(contents, null);
	});
	contents.on("will-navigate", (event) => {
		// The editor reloads itself when the video encoder is missing.
		if (event.url === contents.getURL()) return;
		event.preventDefault();
		log("WARN", "app", "Refused to open another page in a window");
	});
	contents.on("will-attach-webview", (event) => event.preventDefault());
	contents.setWindowOpenHandler(() => ({ action: "deny" }));
});

/** Refuses every web request, and every file outside the app that `mayRead` doesn't know. */
export function guardRequests(session: Session, mayRead: (filePath: string) => boolean) {
	const isDevServer = ({ hostname }: URL) =>
		Boolean(DEV_SERVER) && (hostname === "localhost" || hostname === "127.0.0.1");
	const refused = new Set<string>();
	session.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, ({ url }, callback) => {
		const address = new URL(url);
		if (/^(https?|wss?):$/.test(address.protocol)) {
			callback({ cancel: !isDevServer(address) });
			return;
		}
		if (address.protocol !== "file:") {
			callback({ cancel: false });
			return;
		}
		const filePath = pathOf(url);
		const allowed =
			filePath !== null &&
			(OWN_FOLDERS.some((folder) => isInside(filePath, folder)) || mayRead(filePath));
		// A player asks many times, and one line about it is enough. The name stays out of the log.
		if (!allowed && !refused.has(url)) {
			refused.add(url);
			const where = address.host ? "on another computer" : "outside the open folders";
			log("WARN", "app", `Refused to load a file ${where}`);
		}
		callback({ cancel: !allowed });
	});
}
