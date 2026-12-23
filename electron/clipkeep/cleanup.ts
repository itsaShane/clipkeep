import { BrowserWindow } from "electron";
import type { ClipKeepSettings } from "../../src/clipkeep/settings";
import type { LibraryItem } from "../../src/clipkeep/types";
import { isEditor } from "./guard";
import { listLibrary, removeCapture } from "./library";
import { log } from "./log";
import { getSettings } from "./settings";

const FIRST_LOOK_MS = 2 * 60 * 1000;
const LOOK_EVERY_MS = 60 * 60 * 1000;

/** The captures that these settings would remove now. */
export async function findOld(
	settings: ClipKeepSettings,
	now = Date.now(),
): Promise<LibraryItem[]> {
	const items = await listLibrary(settings);
	return items.filter((item) => item.goesAtMs !== null && item.goesAtMs <= now);
}

export interface CleanupHost {
	/** While there is something being recorded or saved, everything stays where it is. */
	isBusy: () => boolean;
	isOpen: (filePath: string) => boolean;
	changed: () => void;
}

let cleaning: Promise<void> | null = null;

export function removeOldCaptures(host: CleanupHost): Promise<void> {
	cleaning ??= (async () => {
		if (host.isBusy()) return;
		const old = await findOld(getSettings());
		const isEditing = BrowserWindow.getAllWindows().some((win) => isEditor(win.webContents));
		let removed = 0;
		let bytes = 0;
		for (const item of old) {
			if (host.isBusy()) break;
			if (host.isOpen(item.path) || (isEditing && item.kind === "recording")) continue;
			try {
				await removeCapture(item.path, getSettings().removeForGood);
				removed++;
				bytes += item.sizeBytes;
			} catch (error) {
				// It stays, and is tried again later. Never in a rougher way.
				log("WARN", "library", "An old capture couldn't be removed:", error);
			}
		}
		if (removed === 0) return;
		const where = getSettings().removeForGood ? "for good" : "to the bin";
		log("INFO", "library", `Removed ${removed} old captures ${where}, ${bytes} bytes`);
		host.changed();
	})()
		.catch((error) => log("WARN", "library", "Couldn't look for old captures:", error))
		.finally(() => {
			cleaning = null;
		});
	return cleaning;
}

export function startCleanup(host: CleanupHost) {
	const look = () => void removeOldCaptures(host);
	setTimeout(look, FIRST_LOOK_MS);
	setInterval(look, LOOK_EVERY_MS);
}
