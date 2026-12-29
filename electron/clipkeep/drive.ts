import fs from "node:fs";
import path from "node:path";
import { app, safeStorage, shell } from "electron";
import type { DriveState, UploadState } from "../../src/clipkeep/types";
import { errorText, SaidError, say } from "../i18n";
import {
	type Access,
	askProgress,
	dropUpload,
	findFolder,
	type GoogleClient,
	GoogleTrouble,
	isSession,
	linkTo,
	renewAccess,
	revoke,
	sendFile,
	signIn,
	startUpload,
	whoIs,
} from "./google";
import { log } from "./log";
import { inSize } from "./measure";

/**
 * The person's Google Drive: whether it is connected, and which captures go there. One capture
 * is sent at a time. What isn't finished is picked up again later, also after a restart.
 *
 * All of this is in one encrypted file, which is only there while an account is connected.
 * Names, links and the email address stay out of the problem log.
 */

/** Filled in by vite.config.ts. */
declare const __GOOGLE_CLIENT__: GoogleClient | null | undefined;
const client = typeof __GOOGLE_CLIENT__ === "undefined" ? null : (__GOOGLE_CLIENT__ ?? null);

interface Upload {
	status: UploadState["status"];
	size: number;
	modifiedMs: number;
	/** Where Google takes the rest of it. */
	session?: string;
	/** What it is called in Drive, once it is there. */
	id?: string;
	error?: string;
}

interface Connection {
	refreshToken: string;
	email: string;
	folder: string | null;
	/** Google ended the access. The person can connect again. */
	lost: boolean;
	uploads: Record<string, Upload>;
}

let connection: Connection | null = null;
let access: Access | null = null;
let connecting: AbortController | null = null;
let trouble: string | undefined;
let tell: () => void = () => undefined;

/** The one that is being sent now. */
let current: { path: string; stop: AbortController; sent: number } | null = null;
let working = false;
let failures = 0;
let nextTry: NodeJS.Timeout | null = null;

const FIRST_WAIT_MS = 5_000;
const LONGEST_WAIT_MS = 5 * 60_000;

export const isConnected = () => connection !== null && !connection.lost;
/** Also while Google has signed ClipKeep out: what comes in then waits for the person. */
export const hasAccount = () => connection !== null;
const keyOf = (filePath: string) => path.normalize(filePath);

export function driveState(): DriveState {
	const uploads: DriveState["uploads"] = {};
	for (const [filePath, { status, size, error }] of Object.entries(connection?.uploads ?? {})) {
		const sent = current?.path === filePath ? current.sent : 0;
		uploads[filePath] = {
			status,
			// The last bit is Google's answer.
			percent: size > 0 ? Math.min(99, Math.floor((sent / size) * 100)) : 0,
			error,
		};
	}
	const linked = connection ? (connection.lost ? "lost" : "on") : "off";
	return {
		status: client ? (connecting ? "connecting" : linked) : "none",
		email: connection?.email ?? "",
		error: trouble,
		isPaused: nextTry !== null,
		uploads,
	};
}

// ---------------------------------------------------------------- what is remembered

const file = () => path.join(app.getPath("userData"), "google-drive.bin");

/** Linux without a password store would only scramble it with a key that everyone knows. */
async function canKeepSafe(): Promise<boolean> {
	if (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text") {
		return false;
	}
	return safeStorage.isAsyncEncryptionAvailable();
}

let writing: Promise<void> = Promise.resolve();

/** One write after the other, each with what is known by then. */
function remember(): Promise<void> {
	writing = writing
		.then(async () => {
			if (!connection) {
				await fs.promises.rm(file(), { force: true });
				return;
			}
			const data = await safeStorage.encryptStringAsync(JSON.stringify(connection));
			await fs.promises.writeFile(`${file()}.new`, data, { mode: 0o600 });
			await fs.promises.rename(`${file()}.new`, file());
		})
		.catch((error) => log("WARN", "drive", "The connection can't be saved:", error));
	return writing;
}

/** The same uploads, with the one that was being sent back in line. */
const withoutUnderway = (uploads: Connection["uploads"]): Connection["uploads"] =>
	Object.fromEntries(
		Object.entries(uploads).map(([filePath, one]) => [
			filePath,
			{ ...one, status: one.status === "uploading" ? "waiting" : one.status },
		]),
	);

async function recall(): Promise<Connection | null> {
	const data = await fs.promises.readFile(file()).catch((error) => {
		if (error.code === "ENOENT") return null;
		throw error;
	});
	if (!data) return null;
	const { result } = await safeStorage.decryptStringAsync(data);
	const { refreshToken, email, folder, lost, uploads } = JSON.parse(result) as Connection;
	if (typeof refreshToken !== "string" || !refreshToken) return null;
	const found = withoutUnderway(uploads ?? {});
	for (const filePath of Object.keys(found)) {
		if (!fs.existsSync(filePath)) delete found[filePath];
	}
	return {
		refreshToken,
		email: String(email ?? ""),
		folder: typeof folder === "string" ? folder : null,
		lost: lost === true,
		uploads: found,
	};
}

// ---------------------------------------------------------------- connecting

export async function connect(): Promise<void> {
	if (!client || connecting) return;
	const stop = new AbortController();
	connecting = stop;
	trouble = undefined;
	tell();
	try {
		if (!(await canKeepSafe())) throw new SaidError("drive.noSafePlace");
		const { refreshToken, access: given } = await signIn(
			client,
			(address) => shell.openExternal(address),
			{ done: say("drive.pageDone"), failed: say("drive.pageFailed") },
			stop.signal,
		);
		const email = await whoIs(given.token);
		stop.signal.throwIfAborted();
		const before = email !== "" && connection?.email === email ? connection : null;
		// The one that is being sent goes on with the new access.
		stopCurrent();
		connection = {
			refreshToken,
			email,
			// Another account can't get at the folder and the unfinished uploads of the last one.
			folder: before?.folder ?? null,
			lost: false,
			uploads: withoutUnderway(before?.uploads ?? {}),
		};
		access = given;
		await remember();
		log("INFO", "drive", "Connected to Google Drive");
		startWork();
	} catch (error) {
		if (stop.signal.aborted) return;
		log("WARN", "drive", "Connecting to Google Drive failed:", error);
		trouble = error instanceof SaidError ? errorText(error) : explain(error, "drive.signInFailed");
	} finally {
		if (connecting === stop) connecting = null;
		tell();
	}
}

export function stopConnecting() {
	connecting?.abort(new Error("Called off"));
	connecting = null;
	tell();
}

/** Forget everything here first. That works without Google too. */
export async function disconnect(): Promise<void> {
	stopConnecting();
	const before = connection;
	stopCurrent();
	connection = null;
	access = null;
	trouble = undefined;
	if (nextTry) clearTimeout(nextTry);
	nextTry = null;
	failures = 0;
	await remember();
	tell();
	if (!before) return;
	log("INFO", "drive", "Disconnected from Google Drive");
	try {
		await revoke(before.refreshToken);
	} catch (error) {
		log("WARN", "drive", "Google couldn't be told that the access has ended:", error);
		if (!connection) trouble = say("drive.notRemoved");
		tell();
	}
}

function explain(error: unknown, otherwise: string): string {
	if (!(error instanceof GoogleTrouble)) return say(otherwise);
	if (error.kind === "later") return say("drive.noInternet");
	if (error.kind === "full") return say("drive.full");
	return error.status ? say("drive.refused", { code: error.status }) : say(otherwise);
}

async function token(of: Connection): Promise<string> {
	if (!client) throw new GoogleTrouble("signedOut", "No key for Google");
	if (access && access.expiresAt > Date.now()) return access.token;
	const renewed = await renewAccess(client, of.refreshToken);
	if (connection === of) access = renewed;
	return renewed.token;
}

// ---------------------------------------------------------------- uploading

const TYPES: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".mp4": "video/mp4",
	".webm": "video/webm",
	".mov": "video/quicktime",
	".mkv": "video/x-matroska",
};

/**
 * Ask for a file to be sent. It returns at once, and `driveState` says how it goes. Whoever calls
 * this has looked at whether the file is one of ours.
 */
export async function upload(filePath: string): Promise<void> {
	const to = connection;
	if (!to) return;
	const key = keyOf(filePath);
	const { size, mtimeMs } = await fs.promises.stat(filePath).catch((error) => {
		// The error itself has the name of the file in it.
		throw new SaidError("drive.failed", undefined, `The file can't be read: ${error.code}`);
	});
	if (connection !== to) return;
	const before = to.uploads[key];
	const isSameFile = before?.size === size && before.modifiedMs === mtimeMs;
	if (isSameFile && before.status !== "failed") return;
	if (current?.path === key) stopCurrent();
	to.uploads[key] = {
		status: "waiting",
		size,
		modifiedMs: mtimeMs,
		session: isSameFile ? before.session : undefined,
	};
	failures = 0;
	void remember();
	tell();
	startWork();
}

export const isUploading = (filePath: string) => {
	const status = connection?.uploads[keyOf(filePath)]?.status;
	return status === "waiting" || status === "uploading";
};

export function uploadedLink(filePath: string): string | null {
	const id = connection?.uploads[keyOf(filePath)]?.id;
	return id ? linkTo(id) : null;
}

/** Call off an upload, or forget one that is done. What is in Drive already stays there. */
export function forgetUpload(filePath: string) {
	const key = keyOf(filePath);
	const known = connection?.uploads[key];
	if (!connection || !known) return;
	delete connection.uploads[key];
	if (current?.path === key) stopCurrent();
	if (known.session) dropUpload(known.session).catch(() => undefined);
	void remember();
	tell();
}

export function moveUpload(from: string, to: string) {
	const known = connection?.uploads[keyOf(from)];
	if (!connection || !known || keyOf(from) === keyOf(to)) return;
	// It can't go on reading a file that isn't there, and starts again from where Google is.
	if (current?.path === keyOf(from)) stopCurrent();
	delete connection.uploads[keyOf(from)];
	connection.uploads[keyOf(to)] = {
		...known,
		status: known.status === "uploading" ? "waiting" : known.status,
	};
	void remember();
	tell();
	startWork();
}

function stopCurrent() {
	current?.stop.abort(new Error("Called off"));
	current = null;
}

function startWork() {
	if (nextTry) clearTimeout(nextTry);
	nextTry = null;
	if (!working) void work();
}

async function work() {
	working = true;
	try {
		while (isConnected() && connection) {
			const to = connection;
			const next = Object.entries(to.uploads).find(([, one]) => one.status === "waiting");
			if (!next) return;
			const [key, one] = next;
			const stop = new AbortController();
			current = { path: key, stop, sent: 0 };
			one.status = "uploading";
			tell();
			const isStillWanted = () => connection === to && to.uploads[key] === one;
			try {
				await send(to, key, one, stop.signal);
				failures = 0;
			} catch (error) {
				if (stop.signal.aborted || !isStillWanted()) continue;
				if (!settle(to, key, one, error)) return;
			} finally {
				if (current?.stop === stop) current = null;
				if (isStillWanted()) void remember();
				tell();
			}
		}
	} finally {
		working = false;
	}
}

/** What to do about an upload that went wrong. False when the others have to wait too. */
function settle(to: Connection, key: string, one: Upload, error: unknown): boolean {
	const kind = error instanceof GoogleTrouble ? error.kind : null;
	// An error about a file has its name in it.
	const { code } = error as NodeJS.ErrnoException;
	log("WARN", "drive", "An upload stopped:", kind ? error : (code ?? "unknown reason"));
	if (kind === "later") {
		one.status = "waiting";
		const pause = Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** Math.min(failures++, 10));
		nextTry = setTimeout(startWork, pause);
		return false;
	}
	if (kind === "signedOut") {
		one.status = "waiting";
		to.lost = true;
		access = null;
		return false;
	}
	if (code === "ENOENT") {
		delete to.uploads[key];
		void remember();
		return true;
	}
	one.status = "failed";
	one.session = undefined;
	one.error = explain(error, "drive.failed");
	return true;
}

async function send(to: Connection, filePath: string, one: Upload, signal: AbortSignal) {
	const startedAt = Date.now();
	let hasNewToken = false;
	let restarts = 0;
	for (;;) {
		const { size, mtimeMs } = await fs.promises.stat(filePath);
		if (size !== one.size || mtimeMs !== one.modifiedMs) {
			one.session = undefined;
			one.size = size;
			one.modifiedMs = mtimeMs;
		}
		try {
			let progress: Awaited<ReturnType<typeof askProgress>> = { received: 0 };
			if (one.session && isSession(one.session)) {
				progress = await askProgress(one.session, size, signal);
			} else {
				const pass = await token(to);
				const folder = await findFolder(pass, to.folder, signal);
				to.folder = folder;
				const type = TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
				const about = { name: path.basename(filePath), type, size, folder };
				one.session = await startUpload(pass, about, signal);
				await remember();
			}
			signal.throwIfAborted();
			if ("received" in progress) {
				progress = await sendFile(
					one.session,
					{ path: filePath, size, from: progress.received, onProgress: noteSent },
					signal,
				);
			}
			// Google didn't get all of it. The next try asks how far it is.
			if ("received" in progress) throw new GoogleTrouble("later", "Only part of it arrived");
			one.id = progress.id;
			one.session = undefined;
			one.error = undefined;
			one.status = "done";
			log("INFO", "drive", `Uploaded ${inSize(size)} in ${Date.now() - startedAt} ms`);
			return;
		} catch (error) {
			if (!(error instanceof GoogleTrouble) || signal.aborted) throw error;
			// An access that ended early: get a new one, once.
			if (error.kind === "signedOut" && error.status === 401 && !hasNewToken) {
				hasNewToken = true;
				access = null;
				continue;
			}
			// The place to upload to only lasts a week.
			if (error.kind === "gone" && restarts < 2) {
				restarts++;
				one.session = undefined;
				to.folder = null;
				continue;
			}
			throw error;
		}
	}
}

let toldAt = 0;
function noteSent(sent: number) {
	if (!current) return;
	current.sent = sent;
	if (Date.now() - toldAt < 250) return;
	toldAt = Date.now();
	tell();
}

/** `nothingThere` is called when no account turns out to be connected. */
export function startDrive(changed: () => void, nothingThere: () => void) {
	tell = changed;
	if (!client) {
		nothingThere();
		return;
	}
	void lookForConnection(nothingThere);
}

/** The system's password store can be busy, or a virus scanner can hold the file for a moment. */
const LOOK_AGAIN_MS = [1_000, 5_000, 15_000];

async function lookForConnection(nothingThere: () => void) {
	for (const pause of [...LOOK_AGAIN_MS, null]) {
		try {
			const found = await recall();
			// Someone was quicker, and connected in the meantime.
			if (connection) return;
			if (!found) {
				nothingThere();
				return;
			}
			connection = found;
			log("INFO", "drive", `Google Drive is ${found.lost ? "signed out" : "connected"}`);
			tell();
			startWork();
			return;
		} catch (error) {
			log("WARN", "drive", "The connection to Google Drive can't be read:", error);
			if (pause !== null) await new Promise((resolve) => setTimeout(resolve, pause));
			if (connection) return;
		}
	}
	// The choice to upload stays as it is, for when the person has connected again.
	if (!connecting) trouble = say("drive.unreadable");
	tell();
}
