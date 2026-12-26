import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { app, ClipboardItem, clipboard, nativeImage, shell } from "electron";
import { captureBaseName, sanitizeFileName } from "../../src/clipkeep/names";
import type { ClipKeepSettings } from "../../src/clipkeep/settings";
import type { ActionResult, LibraryItem } from "../../src/clipkeep/types";
import { say } from "../i18n";
import { forgetCaptures, isKept, noteCapture, noteRename } from "./captures";
import { discardRecordingFile, finishDiscarding } from "./discard";
import { log } from "./log";
import { isReadableVideo, remuxToMp4 } from "./remux";
import { getLibraryDir, getSettings } from "./settings";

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
	noteCapture(finished);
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

const DAY_MS = 24 * 60 * 60 * 1000;

/** `settings` decides which ones are old, and can be ones that someone is only thinking about. */
export async function listLibrary(
	settings: ClipKeepSettings = getSettings(),
): Promise<LibraryItem[]> {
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
				const kept = isKept(filePath);
				const days = isImage
					? settings.removeScreenshotsAfterDays
					: settings.removeRecordingsAfterDays;
				return {
					path: filePath,
					name: path.parse(entry.name).name,
					kind: isImage ? "screenshot" : "recording",
					sizeBytes: stats.size,
					modifiedMs: stats.mtimeMs,
					hasWebcam: typeof session?.webcamVideoPath === "string",
					kept,
					goesAtMs: kept === false && days > 0 ? stats.mtimeMs + days * DAY_MS : null,
				};
			}),
	);
	return items
		.filter((item): item is LibraryItem => item !== null)
		.sort((a, b) => b.modifiedMs - a.modifiedMs);
}

/** Bin the capture and clear everything the app kept about it (cursor track, webcam). */
export async function trashItem(filePath: string): Promise<ActionResult> {
	if (!isLibraryFile(filePath)) return { success: false, error: say("capture.notOurs") };
	const session = await readSession(filePath);
	await shell.trashItem(path.normalize(filePath));
	const leftovers = [cursorSidecarPath(filePath), sessionSidecarPath(filePath)];
	const webcam = session?.webcamVideoPath;
	if (typeof webcam === "string" && isWithin(webcam, workDir())) leftovers.push(webcam);
	await Promise.all(leftovers.map(removeQuietly));
	forgetCaptures([filePath]);
	return { success: true };
}

/** Remove an old capture with everything that belongs to it. If the file itself can't go, all stays. */
export async function removeCapture(filePath: string, forGood: boolean): Promise<void> {
	if (!isLibraryFile(filePath) || isKept(filePath) !== false) throw new Error("This one stays");
	const session = await readSession(filePath);
	const remove = (target: string) =>
		forGood ? fs.unlink(target) : shell.trashItem(path.normalize(target));
	const rest = [cursorSidecarPath(filePath), sessionSidecarPath(filePath)];
	const webcam = session?.webcamVideoPath;
	if (typeof webcam === "string" && isWithin(webcam, workDir())) rest.push(webcam);
	await remove(filePath);
	forgetCaptures([filePath]);
	for (const target of rest) {
		if (!(await exists(target))) continue;
		await remove(target).catch((error) =>
			log("WARN", "library", "Something that belongs to a removed capture is left:", error),
		);
	}
}

/** How far apart a recording and what ClipKeep keeps about it are written, at most. */
const SAME_TIME_MS = 2 * 60 * 1000;
/** Long enough for a rename or a save that is under way to finish. */
const SETTLED_MS = 2000;

/** What is kept in the work folder about recordings that someone deleted outside ClipKeep. */
async function findOrphans(): Promise<string[][]> {
	const dir = getLibraryDir();
	// A drive that isn't there says nothing about its recordings.
	const inLibrary = await fs.readdir(dir).catch(() => null);
	if (!inLibrary) return [];
	const videos = inLibrary.filter((name) => VIDEO_EXTENSIONS.has(path.extname(name).toLowerCase()));
	const names: string[] = await fs.readdir(workDir()).catch(() => []);
	const orphans: string[][] = [];
	for (const name of names) {
		const base = /^(.+)\.session\.json$/.exec(name)?.[1];
		if (!base || videos.some((video) => path.parse(video).name === base)) continue;
		const sidecar = path.join(workDir(), name);
		const session = await fs
			.readFile(sidecar, "utf-8")
			.then(JSON.parse)
			.catch(() => null);
		const { screenVideoPath: video, webcamVideoPath: webcam } = session ?? {};
		if (typeof video !== "string" || typeof webcam !== "string") continue;
		if (!isWithin(webcam, workDir()) || !(await exists(webcam))) continue;
		// Raw recordings are looked after by recoverRecordings.
		if (isWithin(video, workDir()) || !(await exists(path.dirname(video)))) continue;
		if (await exists(video)) continue;
		// One that was only given another name in its folder still belongs to its webcam video.
		const { mtimeMs } = await fs.stat(sidecar);
		const isRenamed = await Promise.all(
			videos.map(async (other) => {
				if (names.includes(`${path.parse(other).name}.session.json`)) return false;
				const stats = await fs.stat(path.join(dir, other)).catch(() => null);
				return stats !== null && Math.abs(stats.mtimeMs - mtimeMs) < SAME_TIME_MS;
			}),
		);
		if (isRenamed.includes(true)) continue;
		const cursor = path.join(workDir(), `${path.basename(video)}.cursor.json`);
		orphans.push([webcam, sidecar, ...((await exists(cursor)) ? [cursor] : [])]);
	}
	return orphans;
}

let tidying: Promise<void> | null = null;

/**
 * A recording that is deleted in the file manager leaves its webcam video in a folder nobody looks
 * at. Put that in the bin too, from where it can still be brought back.
 */
export function tidyWebcamVideos(): Promise<void> {
	tidying ??= (async () => {
		if ((await findOrphans()).length === 0) return;
		await new Promise((resolve) => setTimeout(resolve, SETTLED_MS));
		for (const files of await findOrphans()) {
			for (const file of files) await shell.trashItem(path.normalize(file));
			log("INFO", "library", "Moved the webcam video of a deleted recording to the bin");
		}
	})()
		.catch((error) => log("WARN", "library", "Couldn't tidy up webcam videos:", error))
		.finally(() => {
			tidying = null;
		});
	return tidying;
}

export async function renameItem(filePath: string, newName: string): Promise<ActionResult> {
	if (!isLibraryFile(filePath)) return { success: false, error: say("capture.notOurs") };
	const base = sanitizeFileName(String(newName));
	if (!base) return { success: false, error: say("capture.badName") };
	const parsed = path.parse(filePath);
	if (base === parsed.name) return { success: true, path: filePath };
	const target = path.join(parsed.dir, `${base}${parsed.ext}`);
	const onlyCaseDiffers = target.toLowerCase() === filePath.toLowerCase();
	if (!onlyCaseDiffers && (await exists(target))) {
		return { success: false, error: say("capture.nameExists") };
	}
	const session = await readSession(filePath);
	await fs.rename(filePath, target);
	noteRename(filePath, target);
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

/** False when it isn't a picture that can be read. */
export async function copyPicture(data: Buffer): Promise<boolean> {
	const image = nativeImage.createFromBuffer(data);
	if (image.isEmpty()) return false;
	const png = data.subarray(1, 4).toString("latin1") === "PNG" ? data : image.toPNG();
	const picture = new Blob([new Uint8Array(png)], { type: "image/png" });
	await clipboard.write([new ClipboardItem({ "image/png": picture })]);
	return true;
}

/** Put the capture on the clipboard so it can be pasted into a chat, email or folder. */
export async function copyFileToClipboard(filePath: string): Promise<boolean> {
	if (isImageFile(filePath)) return copyPicture(await fs.readFile(filePath));
	// Each system turns this into its own kind of copied file.
	const files = `${pathToFileURL(filePath).href}\r\n`;
	await clipboard.write([new ClipboardItem({ "text/uri-list": files })]);
	return true;
}
