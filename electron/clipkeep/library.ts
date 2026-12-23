import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { app, clipboard, nativeImage, shell } from "electron";
import { captureBaseName, sanitizeFileName } from "../../src/clipkeep/names";
import type { ActionResult, LibraryItem } from "../../src/clipkeep/types";
import { discardRecordingFile, finishDiscarding } from "./discard";
import { log } from "./log";
import { isReadableVideo, remuxToMp4 } from "./remux";
import { getLibraryDir } from "./settings";

const VIDEO_EXTENSIONS = new Set([".mp4", ".webm", ".mov"]);
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg"]);

/** Working folder for files the editor needs but people should not have to look at. */
export function workDir(): string {
	return path.join(app.getPath("userData"), "recordings");
}

export function isWithin(filePath: string, dir: string): boolean {
	const relative = path.relative(path.resolve(dir), path.resolve(filePath));
	return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

export function isImageFile(filePath: string): boolean {
	return IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export function isLibraryFile(filePath: unknown): filePath is string {
	if (typeof filePath !== "string" || !isWithin(filePath, getLibraryDir())) return false;
	return isImageFile(filePath) || VIDEO_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

/**
 * Cursor positions and session info sit next to raw recordings in the work folder. For
 * a finished recording in the library they stay in the work folder, matched by name,
 * so the library holds nothing but videos and screenshots.
 */
export function sidecarDirFor(videoPath: string): string {
	return isWithin(videoPath, getLibraryDir()) ? workDir() : path.dirname(videoPath);
}

export function cursorSidecarPath(videoPath: string): string {
	return path.join(sidecarDirFor(videoPath), `${path.basename(videoPath)}.cursor.json`);
}

export function sessionSidecarPath(videoPath: string): string {
	return path.join(sidecarDirFor(videoPath), `${path.parse(videoPath).name}.session.json`);
}

function removeQuietly(filePath: string): Promise<void> {
	return fs.unlink(filePath).catch(() => undefined);
}

async function exists(filePath: string): Promise<boolean> {
	return fs
		.access(filePath, fsConstants.F_OK)
		.then(() => true)
		.catch(() => false);
}

export async function uniquePath(dir: string, base: string, ext: string): Promise<string> {
	let candidate = path.join(dir, `${base}${ext}`);
	for (let n = 2; await exists(candidate); n++) {
		candidate = path.join(dir, `${base} (${n})${ext}`);
	}
	return candidate;
}

/** Files still being written end in this, so they never look like a finished capture. */
const PART = ".clipkeep-part";

/** Replace a file in one step. If writing fails, what was there before is untouched. */
export async function writeWhole(target: string, data: Uint8Array): Promise<void> {
	const part = `${target}${PART}`;
	try {
		await fs.writeFile(part, data);
		await fs.rename(part, target);
	} catch (error) {
		await removeQuietly(part);
		throw error;
	}
}

let naming: Promise<unknown> = Promise.resolve();

/** Move a finished file to a free name. One at a time, so two captures can't pick the same one. */
function placeFile(from: string, dir: string, base: string, ext: string): Promise<string> {
	const placed = naming.then(async () => {
		const target = await uniquePath(dir, base, ext);
		await fs.rename(from, target);
		return target;
	});
	naming = placed.catch(() => undefined);
	return placed;
}

/** Save new data under a free name in a folder. */
export async function saveNew(
	dir: string,
	base: string,
	ext: string,
	data: Uint8Array,
): Promise<string> {
	await fs.mkdir(dir, { recursive: true });
	const part = path.join(dir, `${base}-${randomUUID()}${ext}${PART}`);
	try {
		await fs.writeFile(part, data);
		return await placeFile(part, dir, base, ext);
	} catch (error) {
		await removeQuietly(part);
		throw error;
	}
}

/** Move a file into a folder, which may be on another drive. The original goes last. */
async function moveInto(from: string, dir: string, base: string, ext: string): Promise<string> {
	try {
		return await placeFile(from, dir, base, ext);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
	}
	const part = path.join(dir, `${base}-${randomUUID()}${ext}${PART}`);
	try {
		await fs.copyFile(from, part);
		const target = await placeFile(part, dir, base, ext);
		// It is saved by now. An original that is still held open must not make it look otherwise.
		await discardRecordingFile(from);
		return target;
	} catch (error) {
		await removeQuietly(part);
		throw error;
	}
}

/**
 * Turn a raw recording into the finished file: a normal MP4 in the library folder.
 * The raw file is moved, never copied, so no second version is left behind.
 *
 * `alreadyFinal` is true for the native Windows/macOS helpers, which write a normal MP4
 * themselves. Browser recordings need re-wrapping to get a duration and seek index.
 */
export async function publishRecording(
	rawPath: string,
	createdAt: number,
	alreadyFinal: boolean,
	keepIfUnreadable = false,
): Promise<string> {
	const libraryDir = getLibraryDir();
	await fs.mkdir(libraryDir, { recursive: true });
	const base = captureBaseName("Recording", new Date(createdAt));
	const rawCursor = `${rawPath}.cursor.json`;
	const rawSession = sessionSidecarPath(rawPath);

	let finished: string;
	const part = path.join(libraryDir, `${base}-${randomUUID()}.mp4${PART}`);
	if (!alreadyFinal && (await remuxToMp4(rawPath, part))) {
		finished = await placeFile(part, libraryDir, base, ".mp4");
		// One that can't be deleted yet would be saved a second time at the next start.
		await discardRecordingFile(rawPath);
	} else if (keepIfUnreadable && !(await isReadableVideo(rawPath))) {
		throw new UnreadableRecording();
	} else {
		finished = await moveInto(rawPath, libraryDir, base, path.extname(rawPath).toLowerCase());
	}
	await fs.rename(rawCursor, cursorSidecarPath(finished)).catch(() => undefined);
	await removeQuietly(rawSession);
	return finished;
}

/**
 * Recordings leave the work folder once they are saved to the library. Any still there when the
 * app starts were cut off by a crash, a full disk or a missing folder, so save them now.
 */
export async function recoverRecordings(): Promise<{ recovered: string[]; unreadable: string[] }> {
	const libraryDir = getLibraryDir();
	for (const name of await fs.readdir(libraryDir).catch(() => [])) {
		if (name.endsWith(PART)) await removeQuietly(path.join(libraryDir, name));
	}
	const recovered: string[] = [];
	const unreadable: string[] = [];
	const names = await fs.readdir(workDir()).catch(() => []);
	const discarded = await finishDiscarding(names, (name) => path.join(workDir(), name));
	for (const name of names) {
		if (discarded.has(name)) continue;
		const createdAt = Number(/^recording-(\d+)\.(?:webm|mp4)$/.exec(name)?.[1]);
		if (!createdAt) continue;
		const rawPath = path.join(workDir(), name);
		try {
			const { size } = await fs.stat(rawPath);
			if (size === 0) {
				await removeQuietly(rawPath);
				continue;
			}
			const webcam = names.find((other) =>
				[".webm", ".mp4"].some((ext) => other === `recording-${createdAt}-webcam${ext}`),
			);
			const session = (await readSession(rawPath)) ?? {
				createdAt,
				...(webcam ? { webcamVideoPath: path.join(workDir(), webcam) } : {}),
			};
			const finished = await publishRecording(rawPath, createdAt, false, true);
			await fs.writeFile(
				sessionSidecarPath(finished),
				JSON.stringify({ ...session, screenVideoPath: finished }, null, 2),
				"utf-8",
			);
			recovered.push(finished);
			log("INFO", "capture", "Saved a recording that was left over from an earlier run");
		} catch (error) {
			log("WARN", "capture", `Could not save the left over recording ${rawPath}:`, error);
			if (error instanceof UnreadableRecording && (await hasRoomFor(rawPath))) {
				// Under another name it isn't tried, or mentioned, at every start.
				const kept = path.join(workDir(), `unreadable-${name}`);
				await fs.rename(rawPath, kept).then(
					() => unreadable.push(kept),
					() => undefined,
				);
			}
		}
	}
	return { recovered, unreadable };
}

class UnreadableRecording extends Error {
	constructor() {
		super("It can't be read as a video");
	}
}

/** A full disk also stops a good recording from being converted. That one is worth another try. */
async function hasRoomFor(file: string): Promise<boolean> {
	const { bavail, bsize } = await fs.statfs(getLibraryDir());
	return bavail * bsize > (await fs.stat(file)).size * 2 + 50 * 1024 ** 2;
}

async function readSession(videoPath: string): Promise<Record<string, unknown> | null> {
	try {
		return JSON.parse(await fs.readFile(sessionSidecarPath(videoPath), "utf-8"));
	} catch {
		return null;
	}
}

export async function listLibrary(): Promise<LibraryItem[]> {
	const dir = getLibraryDir();
	const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
	const items = await Promise.all(
		entries
			.filter((entry) => entry.isFile() && isLibraryFile(path.join(dir, entry.name)))
			.map(async (entry): Promise<LibraryItem | null> => {
				const filePath = path.join(dir, entry.name);
				const stats = await fs.stat(filePath).catch(() => null);
				if (!stats) return null;
				const isImage = isImageFile(entry.name);
				const session = isImage ? null : await readSession(filePath);
				return {
					path: filePath,
					name: path.parse(entry.name).name,
					kind: isImage ? "screenshot" : "recording",
					sizeBytes: stats.size,
					modifiedMs: stats.mtimeMs,
					hasWebcam: typeof session?.webcamVideoPath === "string",
				};
			}),
	);
	return items
		.filter((item): item is LibraryItem => item !== null)
		.sort((a, b) => b.modifiedMs - a.modifiedMs);
}

/** Bin the capture and clear everything the app kept about it (cursor track, webcam). */
export async function trashItem(filePath: string): Promise<ActionResult> {
	if (!isLibraryFile(filePath)) return { success: false, error: "Not a ClipKeep file" };
	const session = await readSession(filePath);
	await shell.trashItem(path.normalize(filePath));
	const leftovers = [cursorSidecarPath(filePath), sessionSidecarPath(filePath)];
	const webcam = session?.webcamVideoPath;
	if (typeof webcam === "string" && isWithin(webcam, workDir())) leftovers.push(webcam);
	await Promise.all(leftovers.map(removeQuietly));
	return { success: true };
}

export async function renameItem(filePath: string, newName: string): Promise<ActionResult> {
	if (!isLibraryFile(filePath)) return { success: false, error: "Not a ClipKeep file" };
	const base = sanitizeFileName(String(newName));
	if (!base) return { success: false, error: "That name can't be used for a file" };
	const parsed = path.parse(filePath);
	if (base === parsed.name) return { success: true, path: filePath };
	const target = path.join(parsed.dir, `${base}${parsed.ext}`);
	const onlyCaseDiffers = target.toLowerCase() === filePath.toLowerCase();
	if (!onlyCaseDiffers && (await exists(target))) {
		return { success: false, error: "A capture with that name already exists" };
	}
	const session = await readSession(filePath);
	await fs.rename(filePath, target);
	await fs.rename(cursorSidecarPath(filePath), cursorSidecarPath(target)).catch(() => undefined);
	if (session) {
		const oldSidecar = sessionSidecarPath(filePath);
		const newSidecar = sessionSidecarPath(target);
		await fs.rename(oldSidecar, newSidecar).catch(() => undefined);
		await fs.writeFile(
			newSidecar,
			JSON.stringify({ ...session, screenVideoPath: target }, null, 2),
			"utf-8",
		);
	}
	return { success: true, path: target };
}

function run(command: string, args: string[], env?: Record<string, string>): Promise<boolean> {
	return new Promise((resolve) => {
		execFile(
			command,
			args,
			{ windowsHide: true, timeout: 15_000, env: { ...process.env, ...env } },
			(error) => {
				if (error) console.error(`[clipkeep] ${command} failed:`, error.message);
				resolve(!error);
			},
		);
	});
}

/** Put the capture on the clipboard so it can be pasted into a chat, email or folder. */
export async function copyFileToClipboard(filePath: string): Promise<boolean> {
	if (isImageFile(filePath)) {
		const image = nativeImage.createFromBuffer(await fs.readFile(filePath));
		if (image.isEmpty()) return false;
		clipboard.writeImage(image);
		return true;
	}
	if (process.platform === "win32") {
		// The path travels as an environment variable, so nothing in it can be read as code.
		return run(
			"powershell.exe",
			[
				"-NoProfile",
				"-NonInteractive",
				"-STA",
				"-Command",
				"Set-Clipboard -LiteralPath $env:CLIPKEEP_FILE",
			],
			{ CLIPKEEP_FILE: filePath },
		);
	}
	if (process.platform === "darwin") {
		return run("osascript", [
			"-e",
			"on run argv",
			"-e",
			"set the clipboard to (POSIX file (item 1 of argv))",
			"-e",
			"end run",
			filePath,
		]);
	}
	clipboard.writeBuffer("text/uri-list", Buffer.from(`${pathToFileURL(filePath)}\r\n`));
	return true;
}
