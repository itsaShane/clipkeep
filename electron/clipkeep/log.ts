import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import { app, crashReporter, dialog, ipcMain, shell, type WebContents } from "electron";
import { inEnglish, say } from "../i18n";
import { cleanLogText, failureReason, formatLogEntry, type LogLevel } from "./logText";

/**
 * The problem log: a text file on this computer with errors, crashes, the steps the app took and how
 * long they took. Importing this module starts it, so main.ts imports it before anything else.
 *
 * Every line is written straight away rather than queued, because the lines that matter most are
 * the ones just before a crash.
 */

const LOG_DIR = path.join(app.getPath("userData"), "logs");
const LOG_FILE = path.join(LOG_DIR, "clipkeep.log");
const OLDER_LOG_FILE = path.join(LOG_DIR, "clipkeep-older.log");
/** Exists only while the app is running. Finding it at start means the last run ended badly. */
const RUNNING_FILE = path.join(LOG_DIR, "running");
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const MAX_CRASH_FILES = 5;

let size = -1;
let lastEntry = "";
let repeats = 0;

function append(entry: string) {
	try {
		if (size < 0) {
			fs.mkdirSync(LOG_DIR, { recursive: true });
			size = fs.existsSync(LOG_FILE) ? fs.statSync(LOG_FILE).size : 0;
		}
		if (size > MAX_LOG_BYTES) {
			fs.renameSync(LOG_FILE, OLDER_LOG_FILE);
			size = 0;
		}
		fs.appendFileSync(LOG_FILE, entry);
		size += Buffer.byteLength(entry);
	} catch {
		// A full or locked disk must never stop the app. Look at the file afresh next time.
		size = -1;
	}
}

export function log(level: LogLevel, source: string, ...parts: unknown[]) {
	const text = cleanLogText(
		parts.map((part) => (typeof part === "string" ? part : inspect(part, { depth: 4 }))).join(" "),
		os.homedir(),
	);
	const key = `${level}${source}${text}`;
	if (key === lastEntry) {
		repeats += 1;
		return;
	}
	flushRepeats();
	lastEntry = key;
	append(formatLogEntry(new Date(), level, source, text));
}

/** An error that comes back on every frame would otherwise push everything else out. */
function flushRepeats() {
	if (repeats > 0) {
		append(
			formatLogEntry(new Date(), "INFO", "log", `The line above came ${repeats} more time(s)`),
		);
	}
	repeats = 0;
}

// ---------------------------------------------------------------- what gets logged

/** Everything the app's own code already reports with console.error and friends. */
function captureConsole() {
	const levels = { log: "INFO", info: "INFO", warn: "WARN", error: "ERROR" } as const;
	for (const [method, level] of Object.entries(levels) as ["log", LogLevel][]) {
		const original = console[method].bind(console);
		console[method] = (...args: unknown[]) => {
			original(...args);
			log(level, "app", ...args);
		};
	}
}

/** Requests that come all the time, or that wait for the person and so take no time of ours. */
const NOT_TIMED = new Set([
	"append-recording-chunk",
	"countdown-overlay-set-value",
	"get-selected-source",
	"clipkeep:overlay-init",
]);

/**
 * How long every request from a window takes, and those that throw or report failure, whether or
 * not the window shows it. What is asked and answered stays out: that can be a picture.
 */
function captureFailedRequests() {
	const register = ipcMain.handle.bind(ipcMain);
	ipcMain.handle = (channel, listener) =>
		register(channel, async (event, ...args) => {
			const startedAt = performance.now();
			try {
				const result = await listener(event, ...args);
				if (!NOT_TIMED.has(channel)) {
					const took = Math.round(performance.now() - startedAt);
					log("DEBUG", "request", `${channel} took ${took} ms`);
				}
				const reason = failureReason(result);
				if (reason) log("WARN", "request", `${channel} failed: ${inEnglish(reason)}`);
				return result;
			} catch (error) {
				log("ERROR", "request", `${channel} threw:`, error);
				throw error;
			}
		});
}

/** Since the person started the app, which is a moment before any of its code runs. */
export const sinceLaunch = () =>
	Math.round(Date.now() - (process.getCreationTime() ?? performance.timeOrigin));

export function windowName(contents: WebContents): string {
	try {
		if (contents.getURL().startsWith("data:")) return "recording-outline";
		return new URL(contents.getURL()).searchParams.get("windowType") ?? "window";
	} catch {
		return "window";
	}
}

/** When a window opens, how long until there is something to see, and when it goes. */
function timeWindows() {
	let isFirstWindow = true;
	app.on("browser-window-created", (_event, win) => {
		const createdAt = Date.now();
		const contents = win.webContents;
		let name = "window";
		const note = (text: string) => log("DEBUG", name, text);
		contents.on("did-start-navigation", ({ url, isMainFrame }) => {
			if (!isMainFrame || !url) return;
			setImmediate(() => {
				if (!contents.isDestroyed()) name = windowName(contents);
			});
		});
		contents.on("did-finish-load", () => {
			name = windowName(contents);
			note(`Loaded ${Date.now() - createdAt} ms after opening`);
		});
		win.once("ready-to-show", () => {
			name = windowName(contents);
			const afterLaunch = isFirstWindow ? `, ${sinceLaunch()} ms after launch` : "";
			log("INFO", name, `First picture ${Date.now() - createdAt} ms after opening${afterLaunch}`);
			isFirstWindow = false;
		});
		win.on("show", () => note("Shown"));
		win.on("hide", () => note("Hidden"));
		win.on("closed", () => note(`Closed after ${Math.round((Date.now() - createdAt) / 1000)} s`));
	});
}

/** Uncaught errors in a window reach its console too, so this covers those as well. */
function captureWindows() {
	app.on("web-contents-created", (_event, contents) => {
		contents.on("console-message", ({ level, message, sourceId, lineNumber }) => {
			if (level === "debug") return;
			const where =
				sourceId && level === "error" ? ` (${path.basename(sourceId)}:${lineNumber})` : "";
			const logLevel = level === "error" ? "ERROR" : level === "warning" ? "WARN" : "INFO";
			log(logLevel, windowName(contents), `${message}${where}`);
		});
		contents.on("render-process-gone", (_e, { reason, exitCode }) => {
			if (reason === "clean-exit") return;
			log("ERROR", windowName(contents), `This window crashed: ${reason}, exit code ${exitCode}`);
		});
		contents.on("unresponsive", () => log("WARN", windowName(contents), "Stopped responding"));
		contents.on("responsive", () => log("INFO", windowName(contents), "Responding again"));
		contents.on("preload-error", (_e, _path, error) =>
			log("ERROR", windowName(contents), "Could not start:", error),
		);
		contents.on("did-fail-load", (_e, code, description) => {
			// -3 is a load the app itself replaced with another.
			if (code !== -3) log("ERROR", windowName(contents), `Did not load: ${description} (${code})`);
		});
	});
	app.on("child-process-gone", (_event, { type, name, reason, exitCode }) => {
		if (reason === "clean-exit") return;
		log("ERROR", "app", `${name ?? type} process ended: ${reason}, exit code ${exitCode}`);
	});
}

function captureOwnErrors() {
	// The monitor only listens, so Electron still shows its error window as before.
	process.on("uncaughtExceptionMonitor", (error) => log("ERROR", "app", "Uncaught error:", error));
	process.on("unhandledRejection", (reason) => log("ERROR", "app", "Unhandled rejection:", reason));
}

// ---------------------------------------------------------------- starting and stopping

/** Crash files from Chromium, newest first. They stay on this computer: uploading is off. */
function crashFiles(): { path: string; time: number }[] {
	try {
		const dir = app.getPath("crashDumps");
		return fs
			.readdirSync(dir, { recursive: true, encoding: "utf-8" })
			.filter((name) => name.endsWith(".dmp"))
			.map((name) => path.join(dir, name))
			.map((file) => ({ path: file, time: fs.statSync(file).mtimeMs }))
			.sort((a, b) => b.time - a.time);
	} catch {
		return [];
	}
}

function reportLastRun() {
	let started = 0;
	try {
		started = Number(fs.readFileSync(RUNNING_FILE, "utf-8"));
	} catch {
		return;
	}
	log(
		"WARN",
		"app",
		`The last run, started ${new Date(started).toLocaleString("en-GB")}, did not close normally. It crashed, was ended from outside, or the computer went off.`,
	);
	for (const file of crashFiles()) {
		if (file.time > started) log("WARN", "app", "Crash file from that run:", file.path);
	}
}

/** Call once this copy of the app knows it is the one that stays open. */
export function startLogSession() {
	reportLastRun();
	for (const file of crashFiles().slice(MAX_CRASH_FILES)) {
		try {
			fs.rmSync(file.path, { force: true });
		} catch {
			// Something else has it open. It can go next time.
		}
	}
	try {
		fs.mkdirSync(LOG_DIR, { recursive: true });
		fs.writeFileSync(RUNNING_FILE, String(Date.now()));
	} catch (error) {
		log("WARN", "app", "Could not mark this run as started:", error);
	}
	log(
		"INFO",
		"app",
		`Started ClipKeep ${app.getVersion()} on ${os.version()} ${os.release()} ${process.arch}, ` +
			`Electron ${process.versions.electron}, ${Math.round(os.totalmem() / 1024 ** 3)} GB memory`,
	);
	log("INFO", "app", `The app's own code began ${sinceLaunch()} ms after launch`);
	void app.whenReady().then(() => log("INFO", "app", `Ready ${sinceLaunch()} ms after launch`));
	app.on("quit", () => {
		flushRepeats();
		log("INFO", "app", "Closed normally");
		fs.rmSync(RUNNING_FILE, { force: true });
	});
}

// ---------------------------------------------------------------- reading it

export function readLog(): string {
	flushRepeats();
	return [OLDER_LOG_FILE, LOG_FILE]
		.filter((file) => fs.existsSync(file))
		.map((file) => fs.readFileSync(file, "utf-8"))
		.join("");
}

export async function openLog(): Promise<string> {
	flushRepeats();
	return shell.openPath(LOG_FILE);
}

/** Save one file the person can attach to a message. Returns null if they cancel. */
export async function saveLogCopy(): Promise<string | null> {
	const day = new Date().toLocaleDateString("sv-SE");
	const { canceled, filePath } = await dialog.showSaveDialog({
		title: say("capture.saveLog"),
		defaultPath: path.join(app.getPath("downloads"), `ClipKeep log ${day}.txt`),
		filters: [{ name: say("capture.textFile"), extensions: ["txt"] }],
	});
	if (canceled || !filePath) return null;
	await fs.promises.writeFile(filePath, readLog(), "utf-8");
	return filePath;
}

captureConsole();
captureOwnErrors();
captureFailedRequests();
captureWindows();
timeWindows();
crashReporter.start({ uploadToServer: false });
