import type { ClipKeepSettings } from "./settings";

export type CaptureMode = "screenshot" | "record";

export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** What the library window opens with. */
export type LibraryView = "captures" | "settings";

export interface LibraryItem {
	path: string;
	name: string;
	kind: "recording" | "screenshot";
	sizeBytes: number;
	modifiedMs: number;
	hasWebcam: boolean;
	/** Whether it stays when old captures are removed. Null if ClipKeep didn't make it: it stays. */
	kept: boolean | null;
	/** When it is old enough to be removed, or null if it stays. */
	goesAtMs: number | null;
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

/** What the recorder bar is busy with, so that nothing starts or quits in the middle of it. */
export interface RecorderState {
	starting: boolean;
	saving: boolean;
}

export type RecordingTrouble =
	| "endedEarly"
	| "notSaved"
	| "noWebcam"
	| "recorderGone"
	| "empty"
	| "notStarted"
	| "minimised";

export type ExportStep = "started" | "finished" | "canceled" | "failed";

export interface StartRecordingCommand {
	/** Area in display-independent pixels, relative to the display being recorded. */
	region: Rect | null;
	displaySize: { width: number; height: number };
}

export type UpdateStep = "check" | "download" | "install" | "page";

export interface UpdateState {
	status: "idle" | "checking" | "current" | "available" | "downloading" | "ready" | "failed";
	version?: string;
	percent?: number;
	error?: string;
}

export interface UploadState {
	status: "waiting" | "uploading" | "done" | "failed";
	percent: number;
	error?: string;
}

export interface DriveState {
	/** "none" in a build without a key for Google, "lost" once Google ended the access. */
	status: "none" | "off" | "connecting" | "on" | "lost";
	email: string;
	/** Why connecting or disconnecting didn't go as it should. */
	error?: string;
	/** Google couldn't be reached, and the next try is a while away. */
	isPaused: boolean;
	/** By the path of the capture. */
	uploads: Record<string, UploadState>;
}

export type DriveStep = "connect" | "cancel" | "disconnect";
export type UploadStep = "upload" | "cancel" | "copyLink" | "open";

export interface SettingsPayload {
	settings: ClipKeepSettings;
	platform: string;
	libraryIsSynced: boolean;
	failedHotkeys: string[];
	/** The Windows switch that gives the Print Screen key to Snipping Tool is on. */
	windowsWantsPrintScreen: boolean;
	/** Where the browser loads the extension from, or null when it could not be put there. */
	extensionFolder: string | null;
	version: string;
	update: UpdateState;
}

export type ExtensionSetupStep = "chromeAddress" | "edgeAddress" | "folder" | "show";

export type ActionResult = {
	success: boolean;
	error?: string;
	path?: string;
	/** The result is also on the clipboard. */
	copied?: boolean;
	/** It worked, but there is something the person should know. */
	warning?: string;
};

/** A second screenshot for the one being edited. No data and no error means it was called off. */
export interface AddedScreenshot {
	success: boolean;
	error?: string;
	/** The picture as a PNG file. */
	data?: Uint8Array<ArrayBuffer>;
}

export interface ClipKeepApi {
	recordingSaved: () => Promise<ActionResult>;
	captureArea: (mode: CaptureMode) => Promise<ActionResult>;
	onStartRecording: (callback: (command: StartRecordingCommand) => void) => () => void;
	/** The recorder bar is next to the area being recorded, or no longer. */
	onBarBesideArea: (callback: (beside: boolean) => void) => () => void;
	/** The recorder bar has come on screen, or left it. */
	onBarShown: (callback: (shown: boolean) => void) => () => void;
	onCancelCountdown: (callback: () => void) => () => void;
	setRecorderState: (state: RecorderState) => void;
	/** Tell the person about a recording that ended early or isn't in the library yet. */
	recordingTrouble: (kind: RecordingTrouble) => void;
	getCountdownSeconds: () => Promise<number>;
	/** Waits until an area is asked for: the window is loaded well before that. */
	overlayInit: () => Promise<OverlayInit | null>;
	/** The picture is on the window, so it can be shown. */
	overlayDrawn: () => void;
	overlayDone: (rect: Rect | null) => void;
	overlayCancel: () => void;
	popupData: () => Promise<PopupData | null>;
	popupClose: () => void;
	openLibrary: (view: LibraryView) => Promise<void>;
	/** The library was asked for again while it was open. */
	onLibraryView: (callback: (view: LibraryView) => void) => () => void;
	quit: () => void;
	listLibrary: () => Promise<LibraryItem[]>;
	onLibraryChanged: (callback: () => void) => () => void;
	editItem: (path: string) => Promise<ActionResult>;
	openItem: (path: string) => Promise<ActionResult>;
	copyItem: (path: string) => Promise<ActionResult>;
	revealItem: (path: string) => Promise<ActionResult>;
	trashItem: (path: string) => Promise<ActionResult>;
	keepItem: (path: string, keep: boolean) => Promise<ActionResult>;
	renameItem: (path: string, name: string) => Promise<ActionResult>;
	dragItem: (path: string) => void;
	/** Connect a Google account, or stop using it. */
	driveStep: (step: DriveStep) => Promise<void>;
	driveState: () => Promise<DriveState>;
	onDriveChanged: (callback: () => void) => () => void;
	uploadStep: (path: string, step: UploadStep) => Promise<ActionResult>;
	annotateInit: () => Promise<{ path: string; name: string; data: ArrayBuffer } | null>;
	/** Hides the window, lets the person choose an area, and comes back with the picture of it. */
	addScreenshot: () => Promise<AddedScreenshot>;
	saveImage: (png: ArrayBuffer, asCopy: boolean) => Promise<ActionResult>;
	copyImage: (png: ArrayBuffer) => Promise<ActionResult>;
	setAnnotateDirty: (dirty: boolean) => void;
	getSettings: () => Promise<SettingsPayload>;
	updateSettings: (patch: Partial<ClipKeepSettings>) => Promise<SettingsPayload>;
	/** Hotkeys do nothing while a new one is being chosen. */
	pauseHotkeys: (paused: boolean) => void;
	chooseLibraryDir: () => Promise<SettingsPayload>;
	openLibraryDir: () => Promise<void>;
	onSettingsChanged: (callback: () => void) => () => void;
	/** Copy what the setup steps ask for, or show the extension's folder. */
	extensionSetup: (step: ExtensionSetupStep) => Promise<ActionResult>;
	/** Everything about updates that goes online, one click at a time. */
	updateStep: (step: UpdateStep) => Promise<void>;
	/** The page of the Windows settings that can give the Print Screen key to Snipping Tool. */
	openKeyboardSettings: () => Promise<void>;
	/** For the problem log: how an export goes, with its size and length but not its name. */
	noteExport: (step: ExportStep, detail: string) => void;
	openLog: () => Promise<ActionResult>;
	saveLogCopy: () => Promise<ActionResult>;
}
