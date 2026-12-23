import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { app, dialog, Notification, shell } from "electron";
import type { UpdateState, UpdateStep } from "../../src/clipkeep/types";
import { log } from "./log";
import { downloadRelease, findRelease, type Release, releasePage, unzipSetup } from "./release";
import { getSettings } from "./settings";

/**
 * Updates from the releases on GitHub. Nothing here goes online unless the person clicks "Check
 * now" or chose automatic checks in the settings, and nothing is installed without a click.
 */

const FIRST_LOOK_MS = 30_000;
const TICK_MS = 10 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

let state: UpdateState = { status: "idle" };
let release: Release | null = null;
/** The installer or, on a Mac, the zip file, once it is downloaded. */
let file: string | null = null;
/** Of the installer that was downloaded, because the file can wait on disk for a long time. */
let fingerprint = "";
let installOnQuit = false;
let clearing: Promise<void> = Promise.resolve();
let lastLook = 0;
let toldAbout = "";
let host: { changed: () => void; isBusy: () => boolean; show: () => void };

export const updateState = () => state;

const fingerprintOf = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const folder = () => path.join(app.getPath("userData"), "updates");
const arch = () => (app.runningUnderARM64Translation ? "arm64" : process.arch);

function setState(next: UpdateState) {
	state = next;
	host.changed();
}

function failed(what: string, error: unknown) {
	log("WARN", "update", `${what}:`, error);
	const { code, message } = error as NodeJS.ErrnoException;
	const noConnection =
		/^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH)$/;
	setState({
		status: "failed",
		version: release?.version,
		error: noConnection.test(code ?? "")
			? "GitHub couldn't be reached. Check your internet connection."
			: message,
	});
}

async function check() {
	if (state.status === "checking" || state.status === "downloading" || file) return;
	lastLook = Date.now();
	release = null;
	setState({ status: "checking" });
	try {
		release = await findRelease(app.getVersion(), process.platform, arch());
		log("INFO", "update", release ? `Version ${release.version} is out` : "This is the newest");
		setState(release ? { status: "available", version: release.version } : { status: "current" });
	} catch (error) {
		failed("Looking for an update failed", error);
	}
}

async function download() {
	if (!release || file || state.status === "downloading") return;
	const { version } = release;
	const startedAt = Date.now();
	setState({ status: "downloading", version, percent: 0 });
	try {
		await clearing;
		const isMac = process.platform === "darwin";
		const dir = isMac ? app.getPath("downloads") : folder();
		await fs.mkdir(dir, { recursive: true });
		const zip = path.join(dir, release.file);
		await downloadRelease(release, zip, (part) => {
			const percent = Math.floor(part * 100);
			if (percent !== state.percent) setState({ status: "downloading", version, percent });
		});
		if (isMac) {
			file = zip;
		} else {
			const setup = zip.replace(/\.zip$/, ".exe");
			const data = unzipSetup(await fs.readFile(zip));
			await fs.writeFile(setup, data);
			fingerprint = fingerprintOf(data);
			await fs.rm(zip, { force: true });
			file = setup;
		}
		log(
			"INFO",
			"update",
			`Version ${version} is downloaded, in ${((Date.now() - startedAt) / 1000).toFixed(1)} s`,
		);
		setState({ status: "ready", version });
	} catch (error) {
		failed("Downloading the update failed", error);
	}
}

function install() {
	if (!file) return;
	if (process.platform === "darwin") {
		// macOS lets only an app with a paid certificate replace itself.
		shell.showItemInFolder(file);
		return;
	}
	installOnQuit = true;
	// Unsaved edits and a running recording are asked about first, as with any other way to quit.
	app.quit();
}

/** The person chose to stay, so quitting later on is only quitting. */
export function forgetInstall() {
	installOnQuit = false;
}

function isUnchanged(setup: string) {
	try {
		return fingerprintOf(readFileSync(setup)) === fingerprint;
	} catch {
		return false;
	}
}

/** Everything is closed by now. The setup runs without questions and starts ClipKeep again. */
function startSetup(event: Electron.Event) {
	if (!installOnQuit || !file) return;
	event.preventDefault();
	installOnQuit = false;
	// Electron ignores being told to quit again while it is still being told not to.
	const quit = () => setImmediate(() => app.quit());
	if (!isUnchanged(file)) {
		log("ERROR", "update", "The setup on disk is not the one that was downloaded");
		dialog.showErrorBox(
			"The update wasn't installed",
			`The downloaded file was changed or removed after it was checked, so you still have version ${app.getVersion()}. Open ClipKeep to download it again.`,
		);
		quit();
		return;
	}
	log("INFO", "update", "Starting the setup of the new version");
	const setup = spawn(file, ["/S", "--updated", "--force-run"], {
		detached: true,
		stdio: "ignore",
	});
	setup.once("spawn", () => {
		setup.unref();
		quit();
	});
	setup.once("error", (error) => {
		log("ERROR", "update", "The setup couldn't start:", error);
		dialog.showErrorBox(
			"The update couldn't start",
			`Windows didn't let the setup run, so you still have version ${app.getVersion()}. You can get the new version from ${releasePage()}`,
		);
		quit();
	});
}

export async function updateStep(step: UpdateStep) {
	if (step === "check") await check();
	else if (step === "download") await download();
	else if (step === "install") install();
	else if (step === "page") await shell.openExternal(releasePage(release?.version));
}

/**
 * The setup that brought this version, or one that was never used. Windows keeps a setup's file
 * locked until it has closed, and it starts ClipKeep just before that, so this runs twice.
 */
async function clearLeftovers() {
	if (file || state.status === "downloading") return;
	clearing = fs.rm(folder(), { recursive: true, force: true }).catch((error) => {
		log("INFO", "update", "The last setup can't be deleted yet:", error);
	});
	await clearing;
}

async function lookByItself() {
	const { updates } = getSettings();
	// A message about an update must not end up in a recording.
	if (updates === "off" || host.isBusy() || Date.now() - lastLook < DAY_MS) return;
	await check();
	// The person may have changed their mind while it was looking.
	if (getSettings().updates === "off") return;
	if (state.status === "available" && updates === "download") await download();
	if (!release || !["available", "ready"].includes(state.status)) return;
	if (toldAbout === release.version || host.isBusy()) return;
	toldAbout = release.version;
	const notice = new Notification({
		title: `ClipKeep ${release.version} is ${state.status === "ready" ? "ready to install" : "available"}`,
		body: "Click to open the settings. Nothing is installed until you say so.",
	});
	notice.on("click", host.show);
	notice.show();
}

export function startUpdates(updateHost: typeof host) {
	host = updateHost;
	app.on("will-quit", startSetup);
	setTimeout(async () => {
		await clearLeftovers();
		await lookByItself();
	}, FIRST_LOOK_MS);
	setInterval(() => void lookByItself(), TICK_MS);
	void clearLeftovers();
}

/** Choosing automatic checks looks straight away, so that the choice shows its result. */
export function updateChoiceChanged() {
	lastLook = 0;
	void lookByItself();
}
