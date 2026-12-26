import { type ReactNode, useEffect, useState } from "react";
import { useI18n } from "@/contexts/I18nContext";
import { getAvailableLocales, getLocaleName } from "@/i18n/loader";
import {
	acceleratorFromKeyEvent,
	type ClipKeepSettings,
	formatAccelerator,
	HOTKEY_ACTIONS,
	HOTKEY_LABELS,
	type HotkeyAction,
	PRINT_SCREEN_CHOICES,
	PRINT_SCREEN_ORDER,
	type PrintScreenChoice,
	REMOVE_AFTER_DAYS,
} from "./settings";
import type { ExtensionSetupStep, SettingsPayload, UpdateStep } from "./types";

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
				{hint && <div className="mt-0.5 break-words text-xs text-white/60">{hint}</div>}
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
			{copied === step ? "Copied" : label}
		</button>
	);
	return (
		<Section title="Browser extension">
			<Row
				label={
					settings.extensionSeen
						? `Connected, version ${settings.extensionSeen}`
						: "Capture from your browser's toolbar, and blur parts of a page first"
				}
				hint={
					extensionFolder
						? "For Chrome, Edge and Brave. It is set up once in each browser, and updates along with ClipKeep."
						: "The extension's files couldn't be put in place. The problem log says why."
				}
			>
				{extensionFolder && (
					<button
						type="button"
						aria-expanded={open}
						className={buttonClass}
						onClick={() => setOpen(!open)}
					>
						{open ? "Hide steps" : settings.extensionSeen ? "Set up again" : "Set up"}
					</button>
				)}
			</Row>
			{open && extensionFolder && (
				<ol className="space-y-3 px-4 py-4 text-sm">
					<SetupStep number={1}>
						<span>Paste this into your browser's address bar:</span>
						{copyButton("chromeAddress", "Copy for Chrome or Brave")}
						{copyButton("edgeAddress", "Copy for Edge")}
					</SetupStep>
					<SetupStep number={2}>
						<span>Turn on Developer mode at the top of that page, and leave it on.</span>
					</SetupStep>
					<SetupStep number={3}>
						<span>
							Click Load unpacked, paste this folder where it asks for one, and select it:
						</span>
						{copyButton("folder", "Copy folder")}
						<button
							type="button"
							className={buttonClass}
							onClick={() => void window.clipkeep.extensionSetup("show")}
						>
							Show it
						</button>
						<div className="w-full break-all text-xs text-white/60">{extensionFolder}</div>
					</SetupStep>
					<SetupStep number={4}>
						<span>
							Click the puzzle piece in the toolbar, pin ClipKeep, and click its icon. This page
							then says Connected.
						</span>
					</SetupStep>
				</ol>
			)}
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
	const isMac = platform === "darwin";
	const label = {
		idle: `You have version ${version}`,
		checking: "Asking GitHub…",
		current: `Version ${version} is the newest`,
		available: `Version ${update.version} is available`,
		downloading: `Downloading version ${update.version}: ${update.percent ?? 0}%`,
		ready: `Version ${update.version} is ready`,
		failed: "That didn't work",
	}[update.status];
	const hint =
		update.status === "failed"
			? update.error
			: update.status === "ready"
				? isMac
					? "It's in your Downloads folder. Unzip it, quit ClipKeep, and replace the one in Applications."
					: "ClipKeep closes, updates and opens again, which takes about a minute. Unsaved edits are asked about first."
				: update.status === "available"
					? `You have version ${version}.`
					: "This connects to GitHub, which sees your internet address but nothing about you or your captures.";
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
		<Section title="Updates">
			<Row label="Look for updates by itself">
				<select
					aria-label="Look for updates by itself"
					className={selectClass}
					value={settings.updates}
					onChange={(event) => onChoose(event.target.value as ClipKeepSettings["updates"])}
				>
					<option value="off">Never, stay offline</option>
					<option value="tell">Once a day, and tell me</option>
					<option value="download">Once a day, and download it</option>
				</select>
			</Row>
			<Row label={label} hint={hint}>
				{(update.status === "available" || (update.status === "failed" && update.version)) &&
					step("page", "What's new")}
				{update.status === "failed" && !update.version && step("page", "Open download page")}
				{canCheck && step("check", update.status === "failed" ? "Try again" : "Check now")}
				{update.status === "available" && step("download", "Download")}
				{update.status === "ready" && step("install", isMac ? "Show it" : "Restart and update")}
			</Row>
		</Section>
	);
}

export function SettingsView({
	payload,
	onChange,
}: {
	payload: SettingsPayload;
	onChange: (payload: SettingsPayload) => void;
}) {
	const { settings, platform, libraryIsSynced, failedHotkeys, windowsWantsPrintScreen } = payload;
	const isMac = platform === "darwin";
	const { locale, setLocale } = useI18n();
	const [listeningFor, setListeningFor] = useState<HotkeyAction | null>(null);
	const [logStatus, setLogStatus] = useState<string | null>(null);
	const [hotkeyError, setHotkeyError] = useState<string | null>(null);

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
				setHotkeyError("Choose what Print Screen does in the list below.");
				return;
			}
			const clash = HOTKEY_ACTIONS.find(
				(action) => action !== listeningFor && settings.hotkeys[action] === accelerator,
			);
			if (accelerator && clash) {
				setHotkeyError(`That is already used for "${HOTKEY_LABELS[clash]}".`);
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
	}, [listeningFor, isMac, settings.hotkeys, onChange]);

	return (
		<div className="mx-auto max-w-2xl">
			<Section title="Where captures are saved">
				<Row label="Folder" hint={settings.libraryDir}>
					<button
						type="button"
						className={buttonClass}
						onClick={async () => onChange(await window.clipkeep.chooseLibraryDir())}
					>
						Change
					</button>
				</Row>
				{libraryIsSynced && (
					<p className="px-4 py-3 text-sm text-amber-300">
						This folder looks like it syncs to the cloud, so your captures may be uploaded. Pick a
						folder outside it to keep them only on this computer.
					</p>
				)}
			</Section>

			<Section title="Remove old captures">
				{(
					[
						["removeRecordingsAfterDays", "Remove recordings"],
						["removeScreenshotsAfterDays", "Remove screenshots"],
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
									{days === 0 ? "Never" : days === 365 ? "After a year" : `After ${days} days`}
								</option>
							))}
						</select>
					</Row>
				))}
				<Row
					label="Where they go"
					hint={
						settings.removeForGood
							? "They can't be brought back."
							: "Their space is free once you empty the bin."
					}
				>
					<select
						aria-label="Where they go"
						className={selectClass}
						value={settings.removeForGood ? "gone" : "bin"}
						onChange={(event) => void update({ removeForGood: event.target.value === "gone" })}
					>
						<option value="bin">To the bin</option>
						<option value="gone">Deleted for good</option>
					</select>
				</Row>
				<p className="px-4 py-3 text-xs text-white/60">
					Counted from the last change to a capture. Ones that you pin, rename or use in a project
					stay, and so does everything in the folder that ClipKeep didn't make.
				</p>
			</Section>

			<Section title="Hotkeys">
				{HOTKEY_ACTIONS.map((action) => (
					<Row
						key={action}
						label={HOTKEY_LABELS[action]}
						hint={
							failedHotkeys.includes(action)
								? "Another app is using this one. Choose a different combination."
								: undefined
						}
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
								? "Press keys…"
								: formatAccelerator(settings.hotkeys[action], isMac)}
						</button>
					</Row>
				))}
				{!isMac && (
					<Row
						label="Print Screen key"
						hint={
							failedHotkeys.includes("printScreen")
								? "Another app has this key, so it doesn't reach ClipKeep yet. In the Windows keyboard settings, turn off using Print Screen for screen capture. If that doesn't help, look in OneDrive, Dropbox or another screenshot app."
								: settings.printScreen === "windows"
									? "Can take a ClipKeep screenshot instead of opening Snipping Tool."
									: windowsWantsPrintScreen
										? 'Windows uses this key too, and can take it back. To keep it for ClipKeep, open the Windows settings and turn off "Use the Print screen key to open screen capture".'
										: "The hotkeys above keep working too."
						}
					>
						{settings.printScreen !== "windows" && platform === "win32" && (
							<button
								type="button"
								className={buttonClass}
								onClick={() => void window.clipkeep.openKeyboardSettings()}
							>
								Windows settings
							</button>
						)}
						<select
							aria-label="Print Screen key"
							className={selectClass}
							value={settings.printScreen}
							onChange={(event) =>
								void update({ printScreen: event.target.value as PrintScreenChoice })
							}
						>
							{PRINT_SCREEN_ORDER.map((choice) => (
								<option key={choice} value={choice}>
									{PRINT_SCREEN_CHOICES[choice]}
								</option>
							))}
						</select>
					</Row>
				)}
				<p className="px-4 py-3 text-xs text-white/60">
					{hotkeyError ?? "Click a hotkey and press the new keys. Backspace turns it off."}
				</p>
			</Section>

			<ExtensionSection payload={payload} />

			<Section title="After a capture">
				<Row label="When a recording stops">
					<select
						aria-label="When a recording stops"
						className={selectClass}
						value={settings.afterRecording}
						onChange={(event) =>
							void update({ afterRecording: event.target.value as "popup" | "editor" })
						}
					>
						<option value="popup">Save it and show the popup</option>
						<option value="editor">Save it and open the editor</option>
					</select>
				</Row>
				<Row label="When a screenshot is taken">
					<select
						aria-label="When a screenshot is taken"
						className={selectClass}
						value={settings.afterScreenshot}
						onChange={(event) =>
							void update({ afterScreenshot: event.target.value as "popup" | "editor" })
						}
					>
						<option value="popup">Save it and show the popup</option>
						<option value="editor">Save it and open the annotator</option>
					</select>
				</Row>
				<Row label="Copy each capture so it's ready to paste">
					<input
						type="checkbox"
						aria-label="Copy each capture so it's ready to paste"
						className="h-4 w-4 accent-[#34B27B]"
						checked={settings.copyToClipboard}
						onChange={(event) => void update({ copyToClipboard: event.target.checked })}
					/>
				</Row>
			</Section>

			<Section title="General">
				<Row label="Language" hint="For the recorder bar, the editor and the menus.">
					<select
						aria-label="Language"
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
				<Row label="Countdown before recording">
					<select
						aria-label="Countdown before recording"
						className={selectClass}
						value={settings.countdownSeconds}
						onChange={(event) =>
							void update({ countdownSeconds: event.target.value === "3" ? 3 : 0 })
						}
					>
						<option value="0">None</option>
						<option value="3">3 seconds</option>
					</select>
				</Row>
				<Row label="Start ClipKeep when I sign in">
					<input
						type="checkbox"
						aria-label="Start ClipKeep when I sign in"
						className="h-4 w-4 accent-[#34B27B]"
						checked={settings.openAtLogin}
						onChange={(event) => void update({ openAtLogin: event.target.checked })}
					/>
				</Row>
				<Row label="Quit ClipKeep" hint="The hotkeys stop working until you open it again.">
					<button type="button" className={buttonClass} onClick={() => window.clipkeep.quit()}>
						Quit
					</button>
				</Row>
			</Section>

			<UpdateSection payload={payload} onChoose={(updates) => void update({ updates })} />

			<Section title="If something goes wrong">
				<Row
					label="Problem log"
					hint={
						logStatus ??
						"Errors, crashes, the steps the app took, how long they took and how much memory they used. It stays on this computer and can include file names, but never your captures."
					}
				>
					<button
						type="button"
						className={buttonClass}
						onClick={async () => {
							const { error } = await window.clipkeep.openLog();
							setLogStatus(error ? `The log couldn't be opened: ${error}` : null);
						}}
					>
						Open
					</button>
					<button
						type="button"
						className={buttonClass}
						onClick={async () => {
							const { path, error } = await window.clipkeep.saveLogCopy();
							if (path) setLogStatus(`Saved to ${path}`);
							else if (error) setLogStatus(`The copy couldn't be saved: ${error}`);
						}}
					>
						Save a copy
					</button>
				</Row>
			</Section>

			<p className="text-xs leading-relaxed text-white/60">
				ClipKeep has no account and never uploads anything. It goes online only to look for updates,
				and only when you allow it above. It is based on OpenScreen by Siddharth Vaddem, used under
				the MIT licence.
			</p>
		</div>
	);
}
