import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { app } from "electron";
import { type ClipKeepSettings, normalizeSettings } from "../../src/clipkeep/settings";

let cached: ClipKeepSettings | null = null;

function settingsFile() {
	return path.join(app.getPath("userData"), "clipkeep-settings.json");
}

/** Folder names used by the sync clients people most often have on a work laptop. */
const SYNCED_FOLDER = /(onedrive|dropbox|google ?drive|my drive|icloud|mobile documents|\bbox\b)/i;

export function isSyncedFolder(dir: string): boolean {
	return dir.split(/[\\/]+/).some((segment) => SYNCED_FOLDER.test(segment));
}

/**
 * Videos/ClipKeep, unless the Videos folder is redirected into a cloud-synced folder
 * (OneDrive does this on many work laptops). Captures must stay on this machine by
 * default, so fall back to the plain home folder in that case.
 */
export function defaultLibraryDir(): string {
	const videos = app.getPath("videos");
	const parent = isSyncedFolder(videos) ? app.getPath("home") : videos;
	return path.join(parent, "ClipKeep");
}

export function getSettings(): ClipKeepSettings {
	if (!cached) {
		let raw: unknown = null;
		try {
			raw = JSON.parse(readFileSync(settingsFile(), "utf-8"));
		} catch {
			// First run, or an unreadable file: start from defaults.
		}
		cached = normalizeSettings(raw, defaultLibraryDir());
	}
	return cached;
}

export async function updateSettings(patch: Partial<ClipKeepSettings>): Promise<ClipKeepSettings> {
	cached = normalizeSettings({ ...getSettings(), ...patch }, defaultLibraryDir());
	await fs.mkdir(path.dirname(settingsFile()), { recursive: true });
	await fs.writeFile(settingsFile(), JSON.stringify(cached, null, 2), "utf-8");
	return cached;
}

export function getLibraryDir(): string {
	return getSettings().libraryDir;
}
