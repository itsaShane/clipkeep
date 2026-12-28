import { type ReactNode, useEffect, useState } from "react";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import { getAvailableLocales, getLocaleName } from "@/i18n/loader";
import {
	type AfterCapture,
	acceleratorFromKeyEvent,
	type ClipKeepSettings,
	formatAccelerator,
	HOTKEY_ACTIONS,
	type HotkeyAction,
	PRINT_SCREEN_CHOICES,
	type PrintScreenChoice,
	REMOVE_AFTER_DAYS,
} from "./settings";
import type { DriveState, ExtensionSetupStep, SettingsPayload, UpdateStep } from "./types";

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="mb-8">
			<h2 className="mb-3 text-base font-semibold">{title}</h2>
			<div className="divide-y divide-white/10 rounded-xl border border-white/10 bg-white/[0.04]">
				{children}
			</div>
		</section>
	);
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
	return (
		<div className="flex items-center gap-4 px-4 py-3">
			<div className="min-w-0 flex-1">
				<div className="text-sm">{label}</div>
				{hint && (
					<div className="mt-0.5 break-words text-xs text-white/60">
						<bdi>{hint}</bdi>
					</div>
				)}
			</div>
			{children}
		</div>
	);
}

const buttonClass =
	"shrink-0 rounded-lg bg-white/10 px-3 py-1.5 text-sm hover:bg-white/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#34B27B]";
const selectClass =
	"shrink-0 rounded-lg border border-white/15 bg-[#1b1e25] px-2 py-1.5 text-sm text-white";

function SetupStep({ number, children }: { number: number; children: ReactNode }) {
	return (
		<li className="flex items-start gap-3">
			<span className="mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/15 text-xs font-semibold">
				{number}
			</span>
			<div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{children}</div>
		</li>
	);
}

/** The browser only lets a person add an extension, so walk them through it. */
function ExtensionSection({ payload }: { payload: SettingsPayload }) {
	const { extensionFolder, settings } = payload;
	const t = useScopedT("clipkeep");
	const [open, setOpen] = useState(false);
	const [copied, setCopied] = useState<ExtensionSetupStep | null>(null);
	const copyButton = (step: ExtensionSetupStep, label: string) => (
		<button
			type="button"
			className={buttonClass}
			onClick={async () => {
				if ((await window.clipkeep.extensionSetup(step)).success) setCopied(step);
			}}
		>
			{copied === step ? t("extension.copied") : label}
		</button>
	);
	return (
		<Section title={t("extension.title")}>
			<Row
				label={
					settings.extensionSeen
						? t("extension.connected", { version: settings.extensionSeen })
						: t("extension.what")
				}
				hint={extensionFolder ? t("extension.hint") : t("extension.broken")}
			>
				{extensionFolder && (
					<button
						type="button"
						aria-expanded={open}
						className={buttonClass}
						onClick={() => setOpen(!open)}
					>
						{t(
							open
								? "extension.hideSteps"
								: settings.extensionSeen
									? "extension.setUpAgain"
									: "extension.setUp",
						)}
					</button>
				)}
			</Row>
			{open && extensionFolder && (
				<ol className="space-y-3 px-4 py-4 text-sm">
					<SetupStep number={1}>
						<span>{t("extension.paste")}</span>
						{copyButton("chromeAddress", t("extension.copyChrome"))}
						{copyButton("edgeAddress", t("extension.copyEdge"))}
					</SetupStep>
					<SetupStep number={2}>
						<span>{t("extension.developerMode")}</span>
					</SetupStep>
					<SetupStep number={3}>
						<span>{t("extension.loadUnpacked")}</span>
						{copyButton("folder", t("extension.copyFolder"))}
						<button
							type="button"
							className={buttonClass}
							onClick={() => void window.clipkeep.extensionSetup("show")}
						>
							{t("extension.show")}
						</button>
						<div className="w-full break-all text-xs text-white/60">{extensionFolder}</div>
					</SetupStep>
					<SetupStep number={4}>
						<span>{t("extension.pinIt")}</span>
					</SetupStep>
				</ol>
			)}
		</Section>
	);
}

/** The person's own Google Drive. Until it is connected, ClipKeep has nothing to do with Google. */
function DriveSection({ drive }: { drive: DriveState }) {
	const t = useScopedT("clipkeep");
	const tc = useScopedT("common");
	if (drive.status === "none") return null;
	const label = {
		off: t("drive.off"),
		connecting: t("drive.connecting"),
		on: t("drive.connected", { email: drive.email }),
		lost: t("drive.lost"),
	}[drive.status];
	const hint =
		drive.error ??
		{
			off: t("drive.offHint"),
			connecting: t("drive.connectingHint"),
			on: t("drive.connectedHint"),
			lost: t("drive.lostHint"),
		}[drive.status];
	const step = (name: "connect" | "cancel" | "disconnect", text: string) => (
		<button
			type="button"
			className={buttonClass}
			onClick={() => void window.clipkeep.driveStep(name)}
		>
			{text}
		</button>
	);
	return (
		<Section title="Google Drive">
			<Row label={label} hint={hint}>
				{drive.status === "off" && step("connect", t("drive.connect"))}
				{drive.status === "connecting" && step("cancel", tc("actions.cancel"))}
				{drive.status === "lost" && step("connect", t("drive.connectAgain"))}
				{(drive.status === "on" || drive.status === "lost") &&
					step("disconnect", t("drive.disconnect"))}
			</Row>
		</Section>
	);
}

function UpdateSection({
	payload: { version, platform, update, settings },
	onChoose,
}: {
	payload: SettingsPayload;
	onChoose: (updates: ClipKeepSettings["updates"]) => void;
}) {
	const t = useScopedT("clipkeep");
	const isMac = platform === "darwin";
	const label = {
		idle: t("updates.have", { version }),
		checking: t("updates.asking"),
		current: t("updates.newest", { version }),
		available: t("updates.available", { version: update.version ?? "" }),
		downloading: t("updates.downloading", {
			version: update.version ?? "",
			percent: update.percent ?? 0,
		}),
		ready: t("updates.ready", { version: update.version ?? "" }),
		failed: t("updates.failed"),
	}[update.status];
	const hint =
		update.status === "failed"
			? update.error
			: update.status === "ready"
				? isMac
					? t("updates.macReady")
					: t("updates.windowsReady")
				: update.status === "available"
					? t("updates.have", { version })
					: t("updates.privacy");
	const step = (name: UpdateStep, text: string) => (
		<button
			type="button"
			className={buttonClass}
			onClick={() => void window.clipkeep.updateStep(name)}
		>
			{text}
		</button>
	);
	const canCheck = ["idle", "current", "failed"].includes(update.status);
	return (
		<Section title={t("updates.title")}>
			<Row label={t("updates.byItself")}>
				<select
					aria-label={t("updates.byItself")}
					className={selectClass}
					value={settings.updates}
					onChange={(event) => onChoose(event.target.value as ClipKeepSettings["updates"])}
				>
					<option value="off">{t("updates.never")}</option>
					<option value="tell">{t("updates.tell")}</option>
					<option value="download">{t("updates.download")}</option>
				</select>
			</Row>
			<Row label={label} hint={hint}>
				{(update.status === "available" || (update.status === "failed" && update.version)) &&
					step("page", t("updates.whatsNew"))}
				{update.status === "failed" && !update.version && step("page", t("updates.openPage"))}
				{canCheck &&
					step("check", update.status === "failed" ? t("updates.tryAgain") : t("updates.checkNow"))}
				{update.status === "available" && step("download", t("updates.downloadNow"))}
				{update.status === "ready" &&
					step("install", isMac ? t("extension.show") : t("updates.restart"))}
			</Row>
		</Section>
	);
}

export function SettingsView({
	payload,
	drive,
	onChange,
}: {
	payload: SettingsPayload;
	drive: DriveState | null;
	onChange: (payload: SettingsPayload) => void;
}) {
	const { settings, platform, libraryIsSynced, failedHotkeys, windowsWantsPrintScreen } = payload;
	const isMac = platform === "darwin";
	const { locale, setLocale } = useI18n();
	const t = useScopedT("clipkeep");
	const tc = useScopedT("common");
	const [listeningFor, setListeningFor] = useState<HotkeyAction | null>(null);
	const [logStatus, setLogStatus] = useState<string | null>(null);
	const [hotkeyError, setHotkeyError] = useState<string | null>(null);

	const canUpload = drive?.status === "on" || drive?.status === "lost";
	const uploadChoice = drive && drive.status !== "none" && (
		<option value="upload" disabled={!canUpload}>
			{t("settings.uploadIt")}
		</option>
	);

	const update = async (patch: Partial<ClipKeepSettings>) =>
		onChange(await window.clipkeep.updateSettings(patch));

	useEffect(() => {
		if (!listeningFor) return;
		// A combination that is already a hotkey would start a capture instead of arriving here.
		window.clipkeep.pauseHotkeys(true);
		const stopListening = () => setListeningFor(null);
		const onKey = async (event: KeyboardEvent) => {
			// Windows and Linux report Print Screen only when it is let go.
			if ((event.key === "PrintScreen") !== (event.type === "keyup")) return;
			event.preventDefault();
			event.stopPropagation();
			if (event.key === "Escape") {
				setListeningFor(null);
				return;
			}
			const isClear = event.key === "Backspace" || event.key === "Delete";
			const accelerator = isClear ? "" : acceleratorFromKeyEvent(event, isMac);
			if (accelerator === null) return;
			if (accelerator === "PrintScreen") {
				setHotkeyError(t("settings.printScreenBelow"));
				return;
			}
			const clash = HOTKEY_ACTIONS.find(
				(action) => action !== listeningFor && settings.hotkeys[action] === accelerator,
			);
			if (accelerator && clash) {
				setHotkeyError(t("settings.hotkeyUsed", { action: t(`actions.${clash}`) }));
				return;
			}
			setHotkeyError(null);
			setListeningFor(null);
			onChange(
				await window.clipkeep.updateSettings({
					hotkeys: { ...settings.hotkeys, [listeningFor]: accelerator },
				}),
			);
		};
		window.addEventListener("keydown", onKey, true);
		window.addEventListener("keyup", onKey, true);
		window.addEventListener("blur", stopListening);
		return () => {
			window.removeEventListener("keydown", onKey, true);
			window.removeEventListener("keyup", onKey, true);
			window.removeEventListener("blur", stopListening);
			window.clipkeep.pauseHotkeys(false);
		};
	}, [listeningFor, isMac, settings.hotkeys, onChange, t]);

	return (
		<div className="mx-auto max-w-2xl">
			<Section title={t("settings.where")}>
				<Row label={t("settings.folder")} hint={settings.libraryDir}>
					<button
						type="button"
						className={buttonClass}
						onClick={async () => onChange(await window.clipkeep.chooseLibraryDir())}
					>
						{t("settings.change")}
					</button>
				</Row>
				{libraryIsSynced && (
					<p className="px-4 py-3 text-sm text-amber-300">{t("settings.synced")}</p>
				)}
			</Section>

			<Section title={t("settings.removeOld")}>
				{(
					[
						["removeRecordingsAfterDays", t("settings.removeRecordings")],
						["removeScreenshotsAfterDays", t("settings.removeScreenshots")],
					] as const
				).map(([key, label]) => (
					<Row key={key} label={label}>
						<select
							aria-label={label}
							className={selectClass}
							value={settings[key]}
							onChange={(event) => void update({ [key]: Number(event.target.value) })}
						>
							{REMOVE_AFTER_DAYS.map((days) => (
								<option key={days} value={days}>
									{days === 0
										? t("settings.never")
										: days === 365
											? t("settings.afterYear")
											: t("settings.afterDays", { days })}
								</option>
							))}
						</select>
					</Row>
				))}
				<Row
					label={t("settings.whereTheyGo")}
					hint={settings.removeForGood ? t("settings.cantBringBack") : t("settings.spaceIsFree")}
				>
					<select
						aria-label={t("settings.whereTheyGo")}
						className={selectClass}
						value={settings.removeForGood ? "gone" : "bin"}
						onChange={(event) => void update({ removeForGood: event.target.value === "gone" })}
					>
						<option value="bin">{t("settings.toBin")}</option>
						<option value="gone">{t("settings.forGood")}</option>
					</select>
				</Row>
				<p className="px-4 py-3 text-xs text-white/60">{t("settings.removeHint")}</p>
			</Section>

			<Section title={t("settings.hotkeys")}>
				{HOTKEY_ACTIONS.map((action) => (
					<Row
						key={action}
						label={t(`actions.${action}`)}
						hint={failedHotkeys.includes(action) ? t("settings.hotkeyTaken") : undefined}
					>
						<button
							type="button"
							className={`${buttonClass} min-w-[130px] ${
								listeningFor === action ? "ring-2 ring-[#34B27B]" : ""
							} ${failedHotkeys.includes(action) ? "text-amber-300" : ""}`}
							onClick={() => {
								setHotkeyError(null);
								setListeningFor(listeningFor === action ? null : action);
							}}
						>
							{listeningFor === action
								? t("settings.pressKeys")
								: formatAccelerator(settings.hotkeys[action], isMac) || t("settings.off")}
						</button>
					</Row>
				))}
				{!isMac && (
					<Row
						label={t("settings.printScreen")}
						hint={
							failedHotkeys.includes("printScreen")
								? t("settings.printScreenTaken")
								: settings.printScreen === "windows"
									? t("settings.printScreenCan")
									: windowsWantsPrintScreen
										? t("settings.printScreenWindows")
										: t("settings.printScreenFine")
						}
					>
						{settings.printScreen !== "windows" && platform === "win32" && (
							<button
								type="button"
								className={buttonClass}
								onClick={() => void window.clipkeep.openKeyboardSettings()}
							>
								{t("settings.windowsSettings")}
							</button>
						)}
						<select
							aria-label={t("settings.printScreen")}
							className={selectClass}
							value={settings.printScreen}
							onChange={(event) =>
								void update({ printScreen: event.target.value as PrintScreenChoice })
							}
						>
							{PRINT_SCREEN_CHOICES.map((choice) => (
								<option key={choice} value={choice}>
									{t(`actions.${choice}`)}
								</option>
							))}
						</select>
					</Row>
				)}
				<p className="px-4 py-3 text-xs text-white/60">{hotkeyError ?? t("settings.hotkeyHint")}</p>
			</Section>

			<ExtensionSection payload={payload} />

			{drive && <DriveSection drive={drive} />}

			<Section title={t("settings.afterCapture")}>
				<Row label={t("settings.recordingStops")}>
					<select
						aria-label={t("settings.recordingStops")}
						className={selectClass}
						value={settings.afterRecording}
						onChange={(event) =>
							void update({ afterRecording: event.target.value as AfterCapture })
						}
					>
						<option value="popup">{t("settings.justSave")}</option>
						{uploadChoice}
						<option value="editor">{t("settings.openEditor")}</option>
					</select>
				</Row>
				<Row label={t("settings.screenshotTaken")}>
					<select
						aria-label={t("settings.screenshotTaken")}
						className={selectClass}
						value={settings.afterScreenshot}
						onChange={(event) =>
							void update({ afterScreenshot: event.target.value as AfterCapture })
						}
					>
						<option value="popup">
							{t(settings.copyToClipboard ? "settings.copyIt" : "settings.justSave")}
						</option>
						{uploadChoice}
						<option value="editor">{t("settings.openAnnotator")}</option>
					</select>
				</Row>
				<Row label={t("settings.copyEach")}>
					<input
						type="checkbox"
						aria-label={t("settings.copyEach")}
						className="h-4 w-4 accent-[#34B27B]"
						checked={settings.copyToClipboard}
						onChange={(event) => void update({ copyToClipboard: event.target.checked })}
					/>
				</Row>
			</Section>

			<Section title={t("settings.general")}>
				<Row label={t("settings.language")} hint={t("settings.languageHint")}>
					<select
						data-testid="language"
						aria-label={t("settings.language")}
						className={selectClass}
						value={locale}
						onChange={(event) => setLocale(event.target.value)}
					>
						{getAvailableLocales().map((name) => (
							<option key={name} value={name}>
								{getLocaleName(name)}
							</option>
						))}
					</select>
				</Row>
				<Row label={t("settings.countdown")}>
					<select
						aria-label={t("settings.countdown")}
						className={selectClass}
						value={settings.countdownSeconds}
						onChange={(event) =>
							void update({ countdownSeconds: event.target.value === "3" ? 3 : 0 })
						}
					>
						<option value="0">{t("settings.none")}</option>
						<option value="3">{t("settings.threeSeconds")}</option>
					</select>
				</Row>
				<Row label={t("settings.startAtLogin")}>
					<input
						type="checkbox"
						aria-label={t("settings.startAtLogin")}
						className="h-4 w-4 accent-[#34B27B]"
						checked={settings.openAtLogin}
						onChange={(event) => void update({ openAtLogin: event.target.checked })}
					/>
				</Row>
				<Row label={t("settings.quit")} hint={t("settings.quitHint")}>
					<button type="button" className={buttonClass} onClick={() => window.clipkeep.quit()}>
						{tc("actions.quit")}
					</button>
				</Row>
			</Section>

			<UpdateSection payload={payload} onChoose={(updates) => void update({ updates })} />

			<Section title={t("settings.wrong")}>
				<Row label={t("settings.log")} hint={logStatus ?? t("settings.logHint")}>
					<button
						type="button"
						className={buttonClass}
						onClick={async () => {
							const { error } = await window.clipkeep.openLog();
							setLogStatus(error ? t("settings.logNotOpened", { error }) : null);
						}}
					>
						{tc("actions.open")}
					</button>
					<button
						type="button"
						className={buttonClass}
						onClick={async () => {
							const { path, error } = await window.clipkeep.saveLogCopy();
							if (path) setLogStatus(t("settings.logSaved", { path }));
							else if (error) setLogStatus(t("settings.logNotSaved", { error }));
						}}
					>
						{t("settings.saveCopy")}
					</button>
				</Row>
			</Section>

			<p className="text-xs leading-relaxed text-white/60">{t("settings.about")}</p>
		</div>
	);
}
