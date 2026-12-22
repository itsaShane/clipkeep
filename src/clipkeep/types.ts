import type { ClipKeepSettings } from "./settings";

export type CaptureMode = "screenshot" | "record";

export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface LibraryItem {
	path: string;
	name: string;
	kind: "recording" | "screenshot";
	sizeBytes: number;
	modifiedMs: number;
	hasWebcam: boolean;
}

export interface PopupData {
	path: string;
	name: string;
	kind: "recording" | "screenshot";
	/** Data URL for screenshots; recordings show their own first frame. */
	thumbnail: string | null;
	copied: boolean;
	hasWebcam: boolean;
}

export interface OverlayInit {
	mode: CaptureMode;
	image: string;
	width: number;
	height: number;
}

export interface StartRecordingCommand {
	/** Area in display-independent pixels, relative to the display being recorded. */
	region: Rect | null;
	displaySize: { width: number; height: number };
}

export interface SettingsPayload {
	settings: ClipKeepSettings;
	platform: string;
	libraryIsSynced: boolean;
	failedHotkeys: string[];
}

export type ActionResult = { success: boolean; error?: string; path?: string };

export interface ClipKeepApi {
	recordingSaved: () => Promise<ActionResult>;
	captureArea: (mode: CaptureMode) => Promise<ActionResult>;
	onStartRecording: (callback: (command: StartRecordingCommand) => void) => () => void;
	getCountdownSeconds: () => Promise<number>;
	overlayInit: () => Promise<OverlayInit | null>;
	overlayDone: (rect: Rect | null) => void;
	overlayCancel: () => void;
	popupData: () => Promise<PopupData | null>;
	popupClose: () => void;
	openLibrary: () => Promise<void>;
	listLibrary: () => Promise<LibraryItem[]>;
	onLibraryChanged: (callback: () => void) => () => void;
	editItem: (path: string) => Promise<ActionResult>;
	openItem: (path: string) => Promise<ActionResult>;
	copyItem: (path: string) => Promise<ActionResult>;
	revealItem: (path: string) => Promise<ActionResult>;
	trashItem: (path: string) => Promise<ActionResult>;
	renameItem: (path: string, name: string) => Promise<ActionResult>;
	dragItem: (path: string) => void;
	annotateInit: () => Promise<{ path: string; name: string; data: ArrayBuffer } | null>;
	saveImage: (path: string, png: ArrayBuffer, asCopy: boolean) => Promise<ActionResult>;
	copyImage: (png: ArrayBuffer) => Promise<ActionResult>;
	setAnnotateDirty: (dirty: boolean) => void;
	getSettings: () => Promise<SettingsPayload>;
	updateSettings: (patch: Partial<ClipKeepSettings>) => Promise<SettingsPayload>;
	chooseLibraryDir: () => Promise<SettingsPayload>;
	openLibraryDir: () => Promise<void>;
	openLog: () => Promise<ActionResult>;
	saveLogCopy: () => Promise<ActionResult>;
}
