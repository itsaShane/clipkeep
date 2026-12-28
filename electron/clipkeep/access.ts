import path from "node:path";
import { fileURLToPath } from "node:url";

/** Which files the app's windows may read. A project or a window can ask for any address. */

const SYSTEM = process.platform;
const pathsOf = (system: string) => (system === "win32" ? path.win32 : path.posix);
/** Windows and macOS don't tell capitals apart. */
const asCompared = (filePath: string, system: string) => {
	const full = pathsOf(system).resolve(filePath);
	return system === "linux" ? full : full.toLowerCase();
};

/** Whether a path is a folder itself or anything in it. */
export function isInside(filePath: string, folder: string, system: string = SYSTEM) {
	const { sep } = pathsOf(system);
	const [file, dir] = [asCompared(filePath, system), asCompared(folder, system)];
	return file === dir || file.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

/** False for a path that names another computer: just looking for one makes Windows sign in there. */
export function isOnThisComputer(filePath: string, system: string = SYSTEM) {
	return system === "win32" ? /^[a-z]:[\\/]/i.test(filePath) : /^\/(?!\/)/.test(filePath);
}

/** The path a file:// address points to, or null when it isn't one that can be opened. */
export function pathOf(address: string, system: string = SYSTEM): string | null {
	try {
		return fileURLToPath(new URL(address), { windows: system === "win32" });
	} catch {
		return null;
	}
}

/** Files the person chose, on top of the folders that are always open. */
export class Approvals {
	private readonly files = new Set<string>();
	constructor(private readonly system: string = SYSTEM) {}
	add(filePath: string) {
		this.files.add(asCompared(filePath, this.system));
	}
	has(filePath: string) {
		return this.files.has(asCompared(filePath, this.system));
	}
	delete(filePath: string) {
		return this.files.delete(asCompared(filePath, this.system));
	}
}

/** Videos and GIFs the editor made since the app started, wherever the person put them. */
export const exportedFiles = new Approvals();
