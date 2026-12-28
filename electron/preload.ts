import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { ClipKeepApi, LibraryView, StartRecordingCommand } from "../src/clipkeep/types";
import type { NativeMacRecordingRequest } from "../src/lib/nativeMacRecording";
import type { NativeWindowsRecordingRequest } from "../src/lib/nativeWindowsRecording";
import type { RecordingSession, StoreRecordedSessionInput } from "../src/lib/recordingSession";
import type { ShortcutBinding } from "../src/lib/shortcuts";
import { NATIVE_BRIDGE_CHANNEL, type NativeBridgeRequest } from "../src/native/contracts";

// Asset base URL is passed from the main process via webPreferences.additionalArguments
// (see windows.ts). Sandboxed preloads cannot import node:path / node:url, so we
// can't compute it here.
const ASSET_BASE_URL_ARG_PREFIX = "--asset-base-url=";
const assetBaseUrlArg = process.argv.find((arg) => arg.startsWith(ASSET_BASE_URL_ARG_PREFIX));
const assetBaseUrl = assetBaseUrlArg ? assetBaseUrlArg.slice(ASSET_BASE_URL_ARG_PREFIX.length) : "";

contextBridge.exposeInMainWorld("electronAPI", {
	assetBaseUrl,
	invokeNativeBridge: <TData>(request: NativeBridgeRequest) => {
		return ipcRenderer.invoke(NATIVE_BRIDGE_CHANNEL, request) as Promise<TData>;
	},
	hudOverlayHide: () => {
		ipcRenderer.send("hud-overlay-hide");
	},
	setHudOverlayIgnoreMouseEvents: (ignore: boolean) => {
		ipcRenderer.send("hud-overlay-ignore-mouse-events", ignore);
	},
	setHudOverlayDragging: (dragging: boolean) => ipcRenderer.send("hud-overlay-drag", dragging),
	dragHudOverlay: () => ipcRenderer.send("hud-overlay-dragged"),
	setHudOverlaySize: (width: number, height: number, side: number) => {
		ipcRenderer.send("hud-overlay-set-size", width, height, side);
	},
	getSources: async (opts: Electron.SourcesOptions) => {
		return await ipcRenderer.invoke("get-sources", opts);
	},
	switchToEditor: () => {
		return ipcRenderer.invoke("switch-to-editor");
	},
	switchToHud: () => {
		return ipcRenderer.invoke("switch-to-hud");
	},
	startNewRecording: () => {
		return ipcRenderer.invoke("start-new-recording");
	},
	openSourceSelector: () => {
		return ipcRenderer.invoke("open-source-selector");
	},
	sourceSelectorClosed: () => ipcRenderer.invoke("source-selector-closed"),
	selectSource: (source: ProcessedDesktopSource) => {
		return ipcRenderer.invoke("select-source", source);
	},
	getSelectedSource: () => {
		return ipcRenderer.invoke("get-selected-source");
	},
	requestCameraAccess: () => {
		return ipcRenderer.invoke("request-camera-access");
	},
	requestScreenAccess: () => {
		return ipcRenderer.invoke("request-screen-access");
	},
	requestNativeMacCursorAccess: () => {
		return ipcRenderer.invoke("request-native-mac-cursor-access");
	},
	storeRecordedVideo: (videoData: ArrayBuffer, fileName: string) => {
		return ipcRenderer.invoke("store-recorded-video", videoData, fileName);
	},
	storeRecordedSession: (payload: StoreRecordedSessionInput) => {
		return ipcRenderer.invoke("store-recorded-session", payload);
	},
	openRecordingStream: (fileName: string) => {
		return ipcRenderer.invoke("open-recording-stream", fileName);
	},
	appendRecordingChunk: (fileName: string, chunk: ArrayBuffer) => {
		return ipcRenderer.invoke("append-recording-chunk", fileName, chunk);
	},
	closeRecordingStream: (fileName: string, keepFile: boolean) => {
		return ipcRenderer.invoke("close-recording-stream", fileName, keepFile);
	},

	getRecordedVideoPath: () => {
		return ipcRenderer.invoke("get-recorded-video-path");
	},
	setRecordingState: (
		recording: boolean,
		recordingId?: number,
		cursorCaptureMode?: import("../src/lib/recordingSession").CursorCaptureMode,
	) => {
		return ipcRenderer.invoke("set-recording-state", recording, recordingId, cursorCaptureMode);
	},
	isNativeWindowsCaptureAvailable: () => {
		return ipcRenderer.invoke("is-native-windows-capture-available");
	},
	isNativeMacCaptureAvailable: () => {
		return ipcRenderer.invoke("is-native-mac-capture-available");
	},
	startNativeWindowsRecording: (request: NativeWindowsRecordingRequest) => {
		return ipcRenderer.invoke("start-native-windows-recording", request);
	},
	stopNativeWindowsRecording: (discard?: boolean) => {
		return ipcRenderer.invoke("stop-native-windows-recording", discard);
	},
	pauseNativeWindowsRecording: () => {
		return ipcRenderer.invoke("pause-native-windows-recording");
	},
	resumeNativeWindowsRecording: () => {
		return ipcRenderer.invoke("resume-native-windows-recording");
	},
	startNativeMacRecording: (request: NativeMacRecordingRequest) => {
		return ipcRenderer.invoke("start-native-mac-recording", request);
	},
	pauseNativeMacRecording: () => {
		return ipcRenderer.invoke("pause-native-mac-recording");
	},
	resumeNativeMacRecording: () => {
		return ipcRenderer.invoke("resume-native-mac-recording");
	},
	stopNativeMacRecording: (discard?: boolean) => {
		return ipcRenderer.invoke("stop-native-mac-recording", discard);
	},
	attachNativeWebcamRecording: (payload: {
		screenVideoPath: string;
		recordingId: number;
		webcam: { fileName: string; videoData: ArrayBuffer };
		cursorCaptureMode?: import("../src/lib/recordingSession").CursorCaptureMode;
	}) => {
		return ipcRenderer.invoke("attach-native-webcam-recording", payload);
	},
	getCursorTelemetry: (videoPath?: string) => {
		return ipcRenderer.invoke("get-cursor-telemetry", videoPath);
	},
	onStopRecordingFromTray: (callback: () => void) => {
		const listener = () => callback();
		ipcRenderer.on("stop-recording-from-tray", listener);
		return () => ipcRenderer.removeListener("stop-recording-from-tray", listener);
	},
	pickExportSavePath: (fileName: string, exportFolder?: string) => {
		return ipcRenderer.invoke("pick-export-save-path", fileName, exportFolder);
	},
	writeExportToPath: (videoData: ArrayBuffer, filePath: string) => {
		return ipcRenderer.invoke("write-export-to-path", videoData, filePath);
	},
	openVideoFilePicker: () => {
		return ipcRenderer.invoke("open-video-file-picker");
	},
	setCurrentVideoPath: (path: string) => {
		return ipcRenderer.invoke("set-current-video-path", path);
	},
	setCurrentRecordingSession: (session: RecordingSession | null) => {
		return ipcRenderer.invoke("set-current-recording-session", session);
	},
	getCurrentVideoPath: () => {
		return ipcRenderer.invoke("get-current-video-path");
	},
	getCurrentRecordingSession: () => {
		return ipcRenderer.invoke("get-current-recording-session");
	},
	readBinaryFile: (filePath: string) => {
		return ipcRenderer.invoke("read-binary-file", filePath);
	},
	preparePreviewAudioTrack: (filePath: string) => {
		return ipcRenderer.invoke("prepare-preview-audio-track", filePath);
	},
	clearCurrentVideoPath: () => {
		return ipcRenderer.invoke("clear-current-video-path");
	},
	saveProjectFile: (projectData: unknown, suggestedName?: string, existingProjectPath?: string) => {
		return ipcRenderer.invoke("save-project-file", projectData, suggestedName, existingProjectPath);
	},
	loadProjectFile: (projectFolder?: string) => {
		return ipcRenderer.invoke("load-project-file", projectFolder);
	},
	loadProjectFileFromPath: (filePath: string) => {
		return ipcRenderer.invoke("load-project-file-from-path", filePath);
	},
	getPathForFile: (file: File) => {
		try {
			const filePath = webUtils.getPathForFile(file);
			// Only a file the person really dropped has a path, so this one may be opened.
			if (filePath.toLowerCase().endsWith(".openscreen")) {
				ipcRenderer.send("project-dropped", filePath);
			}
			return filePath;
		} catch {
			return "";
		}
	},
	loadCurrentProjectFile: () => {
		return ipcRenderer.invoke("load-current-project-file");
	},
	onMenuNewProject: (callback: () => void) => {
		const listener = () => callback();
		ipcRenderer.on("menu-new-project", listener);
		return () => ipcRenderer.removeListener("menu-new-project", listener);
	},
	onMenuImportVideo: (callback: () => void) => {
		const listener = () => callback();
		ipcRenderer.on("menu-import-video", listener);
		return () => ipcRenderer.removeListener("menu-import-video", listener);
	},
	onMenuLoadProject: (callback: () => void) => {
		const listener = () => callback();
		ipcRenderer.on("menu-load-project", listener);
		return () => ipcRenderer.removeListener("menu-load-project", listener);
	},
	onMenuSaveProject: (callback: () => void) => {
		const listener = () => callback();
		ipcRenderer.on("menu-save-project", listener);
		return () => ipcRenderer.removeListener("menu-save-project", listener);
	},
	onMenuSaveProjectAs: (callback: () => void) => {
		const listener = () => callback();
		ipcRenderer.on("menu-save-project-as", listener);
		return () => ipcRenderer.removeListener("menu-save-project-as", listener);
	},
	getPlatform: () => {
		return ipcRenderer.invoke("get-platform");
	},
	revealInFolder: (filePath: string) => {
		return ipcRenderer.invoke("reveal-in-folder", filePath);
	},
	getShortcuts: () => {
		return ipcRenderer.invoke("get-shortcuts");
	},
	saveShortcuts: (shortcuts: unknown) => {
		return ipcRenderer.invoke("save-shortcuts", shortcuts);
	},
	updateGlobalShortcut: (binding: ShortcutBinding) => {
		return ipcRenderer.invoke("update-global-shortcut", binding);
	},
	setLocale: (locale: string) => {
		return ipcRenderer.invoke("set-locale", locale);
	},
	saveDiagnostic: (payload: {
		error: string;
		stack?: string;
		projectState: unknown;
		logs: string[];
	}) => {
		return ipcRenderer.invoke("save-diagnostic", payload);
	},
	setMicrophoneExpanded: (expanded: boolean) => {
		ipcRenderer.send("hud:setMicrophoneExpanded", expanded);
	},
	setHasUnsavedChanges: (hasChanges: boolean) => {
		ipcRenderer.send("set-has-unsaved-changes", hasChanges);
	},
	showCountdownOverlay: (value: number, runId: number) => {
		return ipcRenderer.invoke("countdown-overlay-show", value, runId);
	},
	setCountdownOverlayValue: (value: number, runId: number) => {
		return ipcRenderer.invoke("countdown-overlay-set-value", value, runId);
	},
	hideCountdownOverlay: (runId: number) => {
		return ipcRenderer.invoke("countdown-overlay-hide", runId);
	},
	onCountdownOverlayValue: (callback: (value: number | null) => void) => {
		const listener = (_event: unknown, value: number | null) => callback(value);
		ipcRenderer.on("countdown-overlay-value", listener);
		return () => ipcRenderer.removeListener("countdown-overlay-value", listener);
	},
	onRequestSaveBeforeClose: (callback: () => Promise<boolean> | boolean) => {
		const listener = async () => {
			try {
				const shouldClose = await callback();
				ipcRenderer.send("save-before-close-done", shouldClose);
			} catch {
				ipcRenderer.send("save-before-close-done", false);
			}
		};
		ipcRenderer.on("request-save-before-close", listener);
		return () => ipcRenderer.removeListener("request-save-before-close", listener);
	},
	onRequestCloseConfirm: (callback: () => void) => {
		const listener = () => callback();
		ipcRenderer.on("request-close-confirm", listener);
		return () => ipcRenderer.removeListener("request-close-confirm", listener);
	},
	sendCloseConfirmResponse: (choice: "save" | "discard" | "cancel") => {
		ipcRenderer.send("close-confirm-response", choice);
	},
});

function subscribe<T>(channel: string, callback: (payload: T) => void) {
	const listener = (_event: unknown, payload: T) => callback(payload);
	ipcRenderer.on(channel, listener);
	return () => {
		ipcRenderer.removeListener(channel, listener);
	};
}

const clipkeep: ClipKeepApi = {
	recordingSaved: () => ipcRenderer.invoke("clipkeep:recording-saved"),
	captureArea: (mode) => ipcRenderer.invoke("clipkeep:capture-area", mode),
	onStartRecording: (callback) =>
		subscribe<StartRecordingCommand>("clipkeep:start-recording", callback),
	onBarBesideArea: (callback) => subscribe<boolean>("clipkeep:bar-beside-area", callback),
	onBarShown: (callback) => subscribe<boolean>("clipkeep:bar-shown", callback),
	onCancelCountdown: (callback) => subscribe<void>("clipkeep:cancel-countdown", callback),
	recordingTrouble: (kind) => ipcRenderer.send("clipkeep:recording-trouble", kind),
	setRecorderState: (state) => ipcRenderer.send("clipkeep:recorder-state", state),
	getCountdownSeconds: () => ipcRenderer.invoke("clipkeep:countdown"),
	overlayInit: () => ipcRenderer.invoke("clipkeep:overlay-init"),
	overlayDrawn: () => ipcRenderer.send("clipkeep:overlay-drawn"),
	overlayDone: (rect) => ipcRenderer.send("clipkeep:overlay-done", rect),
	overlayCancel: () => ipcRenderer.send("clipkeep:overlay-cancel"),
	popupData: () => ipcRenderer.invoke("clipkeep:popup-data"),
	popupClose: () => ipcRenderer.send("clipkeep:popup-close"),
	openLibrary: (view) => ipcRenderer.invoke("clipkeep:open-library", view),
	onLibraryView: (callback) => subscribe<LibraryView>("clipkeep:library-view", callback),
	quit: () => ipcRenderer.send("clipkeep:quit"),
	listLibrary: () => ipcRenderer.invoke("clipkeep:list-library"),
	onLibraryChanged: (callback) => subscribe<void>("clipkeep:library-changed", callback),
	editItem: (path) => ipcRenderer.invoke("clipkeep:edit-item", path),
	openItem: (path) => ipcRenderer.invoke("clipkeep:open-item", path),
	copyItem: (path) => ipcRenderer.invoke("clipkeep:copy-item", path),
	revealItem: (path) => ipcRenderer.invoke("clipkeep:reveal-item", path),
	trashItem: (path) => ipcRenderer.invoke("clipkeep:trash-item", path),
	keepItem: (path, keep) => ipcRenderer.invoke("clipkeep:keep-item", path, keep),
	renameItem: (path, name) => ipcRenderer.invoke("clipkeep:rename-item", path, name),
	dragItem: (path) => ipcRenderer.send("clipkeep:drag-item", path),
	driveStep: (step) => ipcRenderer.invoke("clipkeep:drive-step", step),
	driveState: () => ipcRenderer.invoke("clipkeep:drive-state"),
	onDriveChanged: (callback) => subscribe<void>("clipkeep:drive-changed", callback),
	uploadStep: (path, step) => ipcRenderer.invoke("clipkeep:upload-step", path, step),
	annotateInit: () => ipcRenderer.invoke("clipkeep:annotate-init"),
	addScreenshot: () => ipcRenderer.invoke("clipkeep:add-screenshot"),
	saveImage: (png, asCopy) => ipcRenderer.invoke("clipkeep:save-image", png, asCopy),
	copyImage: (png) => ipcRenderer.invoke("clipkeep:copy-image", png),
	setAnnotateDirty: (dirty) => ipcRenderer.send("clipkeep:annotate-dirty", dirty),
	getSettings: () => ipcRenderer.invoke("clipkeep:get-settings"),
	updateSettings: (patch) => ipcRenderer.invoke("clipkeep:update-settings", patch),
	pauseHotkeys: (paused) => ipcRenderer.send("clipkeep:pause-hotkeys", paused),
	chooseLibraryDir: () => ipcRenderer.invoke("clipkeep:choose-library-dir"),
	openLibraryDir: () => ipcRenderer.invoke("clipkeep:open-library-dir"),
	onSettingsChanged: (callback) => subscribe<void>("clipkeep:settings-changed", callback),
	openKeyboardSettings: () => ipcRenderer.invoke("clipkeep:open-keyboard-settings"),
	extensionSetup: (step) => ipcRenderer.invoke("clipkeep:extension-setup", step),
	updateStep: (step) => ipcRenderer.invoke("clipkeep:update-step", step),
	noteExport: (step, detail) => ipcRenderer.send("clipkeep:note-export", step, detail),
	openLog: () => ipcRenderer.invoke("clipkeep:open-log"),
	saveLogCopy: () => ipcRenderer.invoke("clipkeep:save-log"),
};

contextBridge.exposeInMainWorld("clipkeep", clipkeep);
