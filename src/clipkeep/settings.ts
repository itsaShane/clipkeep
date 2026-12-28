export const HOTKEY_ACTIONS = [
	"screenshotArea",
	"screenshotScreen",
	"recordArea",
	"recordScreen",
] as const;
export type HotkeyAction = (typeof HOTKEY_ACTIONS)[number];

/** What the Print Screen key does. "windows" leaves it alone. Macs don't have the key. */
export const PRINT_SCREEN_CHOICES = [
	"windows",
	"screenshotArea",
	"screenshotScreen",
	"recorder",
] as const;
export type PrintScreenChoice = (typeof PRINT_SCREEN_CHOICES)[number];

/** After how many days captures can be removed by themselves. 0 is never. */
export const REMOVE_AFTER_DAYS = [0, 7, 14, 30, 60, 90, 180, 365];
const removeAfter = (value: unknown) => REMOVE_AFTER_DAYS.find((days) => days === value) ?? 0;

/** "upload" shows the popup too, and sends the capture to the person's own Google Drive. */
const AFTER_CAPTURE = ["popup", "upload", "editor"] as const;
export type AfterCapture = (typeof AFTER_CAPTURE)[number];
const afterCapture = (value: unknown) =>
	AFTER_CAPTURE.find((choice) => choice === value) ?? "popup";

export interface ClipKeepSettings {
	libraryDir: string;
	/** Electron accelerators; an empty string turns that hotkey off. */
	hotkeys: Record<HotkeyAction, string>;
	printScreen: PrintScreenChoice;
	countdownSeconds: 0 | 3;
	afterRecording: AfterCapture;
	afterScreenshot: AfterCapture;
	copyToClipboard: boolean;
	openAtLogin: boolean;
	removeRecordingsAfterDays: number;
	removeScreenshotsAfterDays: number;
	/** Old captures are deleted for good instead of going to the bin. */
	removeForGood: boolean;
	/** Whether ClipKeep may ask GitHub for a newer version by itself. It installs only on a click. */
	updates: "off" | "tell" | "download";
	/** The version of the browser extension that last reached the app, or empty if none has. */
	extensionSeen: string;
	/** The language of the windows, for what the app says before one is open. Empty until chosen. */
	language: string;
}

export const DEFAULT_HOTKEYS: Record<HotkeyAction, string> = {
	screenshotArea: "CommandOrControl+Alt+5",
	screenshotScreen: "CommandOrControl+Alt+6",
	recordArea: "CommandOrControl+Alt+7",
	recordScreen: "CommandOrControl+Alt+8",
};

/** As a browser extension writes it: one to four numbers with dots between them. */
export const isVersion = (value: unknown): value is string =>
	typeof value === "string" && /^\d{1,5}(\.\d{1,5}){0,3}$/.test(value);

export function normalizeSettings(raw: unknown, defaultLibraryDir: string): ClipKeepSettings {
	const value = (raw && typeof raw === "object" ? raw : {}) as Partial<ClipKeepSettings>;
	const hotkeys = { ...DEFAULT_HOTKEYS };
	for (const action of HOTKEY_ACTIONS) {
		const candidate = value.hotkeys?.[action];
		if (typeof candidate === "string") hotkeys[action] = candidate;
	}
	return {
		libraryDir:
			typeof value.libraryDir === "string" && value.libraryDir.trim()
				? value.libraryDir
				: defaultLibraryDir,
		hotkeys,
		printScreen: PRINT_SCREEN_CHOICES.find((choice) => choice === value.printScreen) ?? "windows",
		countdownSeconds: value.countdownSeconds === 3 ? 3 : 0,
		afterRecording: afterCapture(value.afterRecording),
		afterScreenshot: afterCapture(value.afterScreenshot),
		copyToClipboard: value.copyToClipboard !== false,
		openAtLogin: value.openAtLogin === true,
		removeRecordingsAfterDays: removeAfter(value.removeRecordingsAfterDays),
		removeScreenshotsAfterDays: removeAfter(value.removeScreenshotsAfterDays),
		removeForGood: value.removeForGood === true,
		updates: value.updates === "tell" || value.updates === "download" ? value.updates : "off",
		extensionSeen: isVersion(value.extensionSeen) ? value.extensionSeen : "",
		language:
			typeof value.language === "string" && /^[a-z]{2}(-[A-Z]{2})?$/.test(value.language)
				? value.language
				: "",
	};
}

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "Dead"]);

/** Build an Electron accelerator from a key press, or null while only modifiers are held. */
export function acceleratorFromKeyEvent(
	event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">,
	isMac: boolean,
): string | null {
	// `code` is layout-independent, so Alt+5 on a Mac stays "5" rather than "∞".
	const digitOrLetter = /^(?:Digit|Key)([0-9A-Z])$/.exec(event.code);
	if (!digitOrLetter && MODIFIER_KEYS.has(event.key)) return null;

	let key = "";
	if (digitOrLetter) key = digitOrLetter[1];
	else if (/^F\d{1,2}$/.test(event.key)) key = event.key;
	else if (event.key === "PrintScreen") key = "PrintScreen";
	else return null;

	const parts: string[] = [];
	const primary = isMac ? event.metaKey : event.ctrlKey;
	const secondary = isMac ? event.ctrlKey : event.metaKey;
	if (primary) parts.push("CommandOrControl");
	if (secondary) parts.push(isMac ? "Control" : "Super");
	if (event.altKey) parts.push("Alt");
	if (event.shiftKey) parts.push("Shift");

	// A plain letter or Shift+letter would swallow normal typing in every app.
	const worksWithoutModifier = /^F\d/.test(key) || key === "PrintScreen";
	if (parts.every((part) => part === "Shift") && !worksWithoutModifier) return null;
	return [...parts, key].join("+");
}

/** Empty for a hotkey that is turned off. */
export function formatAccelerator(accelerator: string, isMac: boolean): string {
	if (!accelerator) return "";
	const names: Record<string, string> = isMac
		? { CommandOrControl: "⌘", Alt: "⌥", Shift: "⇧", Control: "⌃" }
		: { CommandOrControl: "Ctrl", Super: "Win" };
	return accelerator
		.split("+")
		.map((part) => names[part] ?? part)
		.join(isMac ? " " : " + ");
}
