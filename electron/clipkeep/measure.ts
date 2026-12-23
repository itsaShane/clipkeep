import fs from "node:fs/promises";
import os from "node:os";
import { app, powerMonitor, screen, type WebContents, webContents } from "electron";
import { log, sinceLaunch, windowName } from "./log";
import { memoryLine } from "./logText";

/** Notes for the problem log about how the app is doing: its memory, and the computer around it. */

const MINUTE_MS = 60_000;
/** How many minutes between notes while nothing much is going on. */
const QUIET_MINUTES = 10;
const MB = 1024 ** 2;
const GB = 1024 ** 3;

const AFTER_STARTING = "after starting";
let startTotal: number | null = null;

/** Write down how much memory every part of the app uses. */
export function noteMemory(when: string) {
	const windows = new Map<number, string[]>();
	for (const contents of webContents.getAllWebContents()) {
		if (contents.isDestroyed() || contents.isCrashed()) continue;
		const pid = contents.getOSProcessId();
		windows.set(pid, [...(windows.get(pid) ?? []), windowName(contents)]);
	}
	const parts = app.getAppMetrics().map(({ pid, type, name, memory, cpu }) => ({
		name: windows.get(pid)?.join("+") ?? (type === "Browser" ? "main" : (name ?? type)),
		// Only Windows says what is a process's own. Elsewhere shared memory is counted each time.
		mb: (memory.privateBytes ?? memory.workingSetSize) / 1024,
		cpu: cpu.percentCPUUsage,
	}));
	const total = parts.reduce((sum, { mb }) => sum + mb, 0);
	const growth = startTotal === null ? null : total - startTotal;
	if (when === AFTER_STARTING) startTotal = total;
	log("INFO", "memory", memoryLine(when, parts, growth, os.freemem() / GB, os.totalmem() / GB));
}

export async function noteFreeSpace(what: string, dir: string) {
	try {
		const { bavail, bsize } = await fs.statfs(dir);
		log("INFO", "app", `${what}: ${((bavail * bsize) / GB).toFixed(1)} GB free`);
	} catch (error) {
		log("WARN", "app", `${what}: the free space can't be read:`, error);
	}
}

// ---------------------------------------------------------------- exports

let exporting: { editor: WebContents; startedAt: number } | null = null;

const isExporting = () =>
	!!exporting && !exporting.editor.isDestroyed() && !exporting.editor.isCrashed();

export function noteExport(editor: WebContents, step: string, detail: string) {
	if (step === "started") {
		exporting = { editor, startedAt: Date.now() };
		log("INFO", "export", `Export started: ${detail}`);
		noteMemory("before an export");
		return;
	}
	if (exporting?.editor !== editor) return;
	const seconds = ((Date.now() - exporting.startedAt) / 1000).toFixed(1);
	exporting = null;
	log(
		step === "failed" ? "WARN" : "INFO",
		"export",
		`Export ${step} after ${seconds} s${detail ? `: ${detail}` : ""}`,
	);
	noteMemory("after an export");
}

// ---------------------------------------------------------------- all along

let lastDisplays = "";
export function noteDisplays() {
	const displays = screen
		.getAllDisplays()
		.map(({ size: { width, height }, scaleFactor }) => `${width}x${height} at ${scaleFactor}x`)
		.join(", ");
	// The taskbar coming and going counts as a change of the screen too.
	if (displays === lastDisplays) return;
	lastDisplays = displays;
	log("INFO", "app", `Displays: ${displays}`);
}

function noteGraphics() {
	const { video_encode, video_decode, gpu_compositing, webgl } = app.getGPUFeatureStatus();
	log(
		"INFO",
		"app",
		`Graphics: drawing ${gpu_compositing}, video encoding ${video_encode}, video decoding ${video_decode}, WebGL ${webgl}`,
	);
}

/** Call once, when the app is ready. */
export function startMeasuring(isRecording: () => boolean) {
	log("INFO", "app", `The capture tools are ready ${sinceLaunch()} ms after launch`);
	const [processor] = os.cpus();
	log("INFO", "app", `Processor: ${processor?.model.trim()}, ${os.cpus().length} threads`);
	noteDisplays();
	for (const event of ["display-added", "display-removed", "display-metrics-changed"] as const) {
		screen.on(event as "display-added", noteDisplays);
	}
	powerMonitor.on("suspend", () => log("INFO", "app", "The computer goes to sleep"));
	powerMonitor.on("resume", () => log("INFO", "app", "The computer is awake again"));
	// By then the first windows are there, and the graphics card has said what it can do.
	setTimeout(() => {
		noteGraphics();
		noteMemory(AFTER_STARTING);
	}, 10_000);
	let minutes = 0;
	setInterval(() => {
		minutes += 1;
		if (isRecording()) noteMemory("while recording");
		else if (isExporting()) noteMemory("while exporting");
		else if (minutes % QUIET_MINUTES === 0) noteMemory("now");
	}, MINUTE_MS);
}

export const inSize = (bytes: number) =>
	bytes < MB ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / MB).toFixed(1)} MB`;
