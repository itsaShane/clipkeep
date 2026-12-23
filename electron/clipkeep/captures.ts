import fs from "node:fs";
import path from "node:path";
import { app } from "electron";
import { isCaptureName } from "../../src/clipkeep/names";
import { log } from "./log";
import { defaultLibraryDir, getLibraryDir } from "./settings";

/**
 * Which files ClipKeep made, and which of them have to stay. The library shows every picture and
 * video in its folder, and that can be any folder. So nothing that isn't in this list is ever
 * removed by itself: it could be somebody's holiday photo.
 */
type Captures = Record<string, { keep: boolean }>;

let cached: Captures | null = null;
const file = () => path.join(app.getPath("userData"), "captures.json");

function read(): Captures {
	if (cached) return cached;
	const found: Captures = {};
	try {
		for (const [name, entry] of Object.entries(JSON.parse(fs.readFileSync(file(), "utf-8")))) {
			// Anything unclear stays.
			found[name] = { keep: (entry as { keep?: unknown } | null)?.keep !== false };
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") Object.assign(found, earlierOnes());
		else log("WARN", "library", "The list of captures can't be read. What was in it stays:", error);
	}
	cached = found;
	return found;
}

/**
 * Captures from before there was a list. Macs name their own screenshots the same way, so there
 * this only looks in the folder that is ClipKeep's own.
 */
function earlierOnes(): Captures {
	const dir = process.platform === "darwin" ? defaultLibraryDir() : getLibraryDir();
	const found: Captures = {};
	try {
		const names = fs.readdirSync(dir);
		for (const name of names) {
			if (isCaptureName(path.parse(name).name)) found[path.join(dir, name)] = { keep: false };
		}
		for (const name of names.filter((name) => name.endsWith(".openscreen"))) {
			const project = fs.readFileSync(path.join(dir, name), "utf-8");
			for (const used of Object.keys(found)) {
				if (project.includes(path.basename(used))) found[used].keep = true;
			}
		}
		return found;
	} catch (error) {
		// Without a complete picture, none of them can go.
		log("WARN", "library", "Couldn't look through earlier captures, so they all stay:", error);
		return {};
	}
}

function write(captures: Captures) {
	cached = captures;
	try {
		fs.writeFileSync(`${file()}.new`, JSON.stringify(captures, null, 1), "utf-8");
		fs.renameSync(`${file()}.new`, file());
	} catch (error) {
		log("WARN", "library", "The list of captures can't be saved:", error);
	}
}

export function noteCapture(filePath: string) {
	write({ ...read(), [path.normalize(filePath)]: { keep: false } });
}

/** Someone who gives a capture a name wants to find it again, so it stays. */
export function noteRename(from: string, to: string) {
	const { [path.normalize(from)]: entry, ...others } = read();
	if (entry) write({ ...others, [path.normalize(to)]: { keep: true } });
}

/** False if ClipKeep didn't make it, which means that it stays anyway. */
export function keepCapture(filePath: string, keep: boolean): boolean {
	const captures = read();
	const entry = captures[path.normalize(filePath)];
	if (!entry) return false;
	if (entry.keep !== keep) write({ ...captures, [path.normalize(filePath)]: { keep } });
	return true;
}

/** Null for a file that ClipKeep didn't make. */
export function isKept(filePath: string): boolean | null {
	return read()[path.normalize(filePath)]?.keep ?? null;
}

export function forgetCaptures(filePaths: string[]) {
	const gone = new Set(filePaths.map((filePath) => path.normalize(filePath)));
	const captures = read();
	const left = Object.entries(captures).filter(([name]) => !gone.has(name));
	if (left.length < Object.keys(captures).length) write(Object.fromEntries(left));
}
