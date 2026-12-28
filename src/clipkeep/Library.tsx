import { Copy, FolderOpen, Pencil, Pin, Play, Settings, Trash2, Video } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import { directionOf } from "@/i18n/loader";
import { DriveButtons, useDrive } from "./DriveButtons";
import { toFileUrl } from "./fileUrl";
import { SettingsView } from "./SettingsView";
import { sayOpen } from "./sayOpen";
import { formatAccelerator } from "./settings";
import type { ActionResult, DriveState, LibraryItem, SettingsPayload } from "./types";

type View = "all" | "recording" | "screenshot" | "settings";

const TABS = [
	{ id: "all", label: "library.all" },
	{ id: "recording", label: "library.recordings" },
	{ id: "screenshot", label: "library.screenshots" },
] as const;

function formatSize(bytes: number): string {
	if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	const mb = bytes / (1024 * 1024);
	return mb < 1024 ? `${mb.toFixed(1)} MB` : `${(mb / 1024).toFixed(2)} GB`;
}

const formatWhen = (ms: number, locale: string) =>
	new Date(ms).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });

function goesWhen(ms: number, t: (key: string, vars?: { days: number }) => string): string {
	const days = Math.ceil((ms - Date.now()) / (24 * 60 * 60 * 1000));
	if (days <= 0) return t("library.goesSoon");
	return days === 1 ? t("library.goesInADay") : t("library.goesInDays", { days });
}

async function report(work: Promise<ActionResult>, done?: string) {
	const result = await work;
	if (result.success && done) toast.success(done);
	if (!result.success && result.error) toast.error(result.error);
}

function LibraryCard({
	item,
	canPin,
	drive,
}: {
	item: LibraryItem;
	canPin: boolean;
	drive: DriveState | null;
}) {
	const { locale } = useI18n();
	const t = useScopedT("clipkeep");
	const tc = useScopedT("common");
	const [name, setName] = useState(item.name);
	useEffect(() => setName(item.name), [item.name]);

	const isRecording = item.kind === "recording";
	const url = toFileUrl(item.path);
	const iconButton =
		"rounded-md p-2 text-white/70 hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#34B27B]";

	const commitName = async () => {
		if (name.trim() === item.name) {
			setName(item.name);
			return;
		}
		const result = await window.clipkeep.renameItem(item.path, name);
		if (!result.success) {
			toast.error(result.error ?? t("library.renameFailed"));
			setName(item.name);
		}
	};

	return (
		<li
			data-testid="library-item"
			className="flex flex-col overflow-hidden rounded-xl border border-white/10 bg-white/[0.04]"
		>
			<button
				type="button"
				aria-label={t("library.open", { name: item.name })}
				className="group relative flex h-40 items-center justify-center overflow-hidden bg-black/50"
				draggable
				onDragStart={(event) => {
					event.preventDefault();
					window.clipkeep.dragItem(item.path);
				}}
				onClick={() => void report(window.clipkeep.openItem(item.path))}
			>
				{isRecording ? (
					<video src={`${url}#t=0.1`} preload="metadata" muted className="max-h-full max-w-full" />
				) : (
					<img
						src={`${url}?v=${item.modifiedMs}`}
						alt=""
						loading="lazy"
						className="max-h-full max-w-full"
					/>
				)}
				{isRecording && (
					<span className="absolute bottom-2 left-2 flex items-center gap-1 rounded bg-black/75 px-1.5 py-0.5 text-[11px] text-white">
						<Video size={12} /> {t(item.hasWebcam ? "library.videoWebcam" : "library.video")}
					</span>
				)}
			</button>
			<div className="flex flex-1 flex-col gap-1 p-3">
				<input
					aria-label={t("library.name")}
					value={name}
					onChange={(event) => setName(event.target.value)}
					onBlur={() => void commitName()}
					onKeyDown={(event) => {
						if (event.key === "Enter") event.currentTarget.blur();
						if (event.key === "Escape") setName(item.name);
					}}
					className="-mx-1 truncate rounded bg-transparent px-1 text-sm font-medium text-white hover:bg-white/5 focus:bg-white/10 focus:outline-none focus:ring-1 focus:ring-[#34B27B]"
				/>
				<div className="text-xs text-white/60">
					{formatWhen(item.modifiedMs, locale)} · {formatSize(item.sizeBytes)}
					{item.goesAtMs !== null && ` · ${goesWhen(item.goesAtMs, t)}`}
				</div>
				<div className="mt-1 flex items-center gap-1">
					<button
						type="button"
						className="me-auto flex items-center gap-1.5 rounded-md bg-[#34B27B] px-2.5 py-1.5 text-xs font-semibold text-[#06150e] hover:bg-[#45c98e]"
						onClick={() => void report(window.clipkeep.editItem(item.path))}
					>
						<Pencil size={13} /> {t(isRecording ? "library.edit" : "library.annotate")}
					</button>
					{canPin && item.kept !== null && (
						<button
							type="button"
							title={t(item.kept ? "library.pinned" : "library.pin")}
							aria-label={t("library.pinShort")}
							aria-pressed={item.kept}
							className={`${iconButton} ${item.kept ? "!text-[#34B27B]" : ""}`}
							onClick={() => void report(window.clipkeep.keepItem(item.path, !item.kept))}
						>
							<Pin size={15} fill={item.kept ? "currentColor" : "none"} />
						</button>
					)}
					<button
						type="button"
						title={tc("actions.copy")}
						aria-label={tc("actions.copy")}
						className={iconButton}
						onClick={() => void report(window.clipkeep.copyItem(item.path), t("library.copied"))}
					>
						<Copy size={15} />
					</button>
					<button
						type="button"
						title={t("library.showInFolder")}
						aria-label={t("library.showInFolder")}
						className={iconButton}
						onClick={() => void report(window.clipkeep.revealItem(item.path))}
					>
						<FolderOpen size={15} />
					</button>
					<button
						type="button"
						title={t("library.moveToBin")}
						aria-label={t("library.moveToBin")}
						className={`${iconButton} hover:bg-red-500/20`}
						onClick={() =>
							void report(window.clipkeep.trashItem(item.path), t("library.movedToBin"))
						}
					>
						<Trash2 size={15} />
					</button>
				</div>
				<DriveButtons
					path={item.path}
					drive={drive}
					label={item.hasWebcam ? t("drive.uploadNoWebcam") : undefined}
					className="flex items-center justify-center gap-1.5 rounded-md bg-white/[0.07] px-2 py-1.5 text-xs font-medium text-white/90 hover:bg-white/[0.14] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#34B27B]"
					onResult={(result, done) => void report(Promise.resolve(result), done)}
				/>
			</div>
		</li>
	);
}

export default function Library() {
	const { locale } = useI18n();
	const t = useScopedT("clipkeep");
	const [view, setView] = useState<View>(() =>
		new URLSearchParams(window.location.search).get("view") === "settings" ? "settings" : "all",
	);
	useEffect(
		() =>
			window.clipkeep.onLibraryView((asked) =>
				setView((shown) =>
					asked === "settings" ? "settings" : shown === "settings" ? "all" : shown,
				),
			),
		[],
	);
	const [items, setItems] = useState<LibraryItem[] | null>(null);
	const [payload, setPayload] = useState<SettingsPayload | null>(null);
	const drive = useDrive();

	const refresh = useCallback(() => {
		void window.clipkeep.listLibrary().then((found) => {
			setItems(found);
			sayOpen(`a list of ${found.length} captures`);
		});
	}, []);

	useEffect(() => {
		refresh();
		const readSettings = () => void window.clipkeep.getSettings().then(setPayload);
		readSettings();
		// Files can also be changed in Explorer or Finder while the window is in the background.
		window.addEventListener("focus", refresh);
		const stop = window.clipkeep.onLibraryChanged(refresh);
		const stopSettings = window.clipkeep.onSettingsChanged(readSettings);
		return () => {
			window.removeEventListener("focus", refresh);
			stop();
			stopSettings();
		};
	}, [refresh]);

	const shown = useMemo(
		() => (items ?? []).filter((item) => view === "all" || item.kind === view),
		[items, view],
	);

	const removesOld =
		(payload?.settings.removeRecordingsAfterDays ?? 0) > 0 ||
		(payload?.settings.removeScreenshotsAfterDays ?? 0) > 0;
	const isMac = payload?.platform === "darwin";
	const hotkeys = payload?.settings.hotkeys;
	const hotkey = (keys: string) => formatAccelerator(keys, isMac) || t("settings.off");
	const tabClass = (active: boolean) =>
		`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
			active ? "bg-white/15 text-white" : "text-white/65 hover:bg-white/10 hover:text-white"
		}`;

	return (
		<div dir={directionOf(locale)} className="flex h-screen flex-col bg-[#111318] text-white">
			<header className="flex items-center gap-1 border-b border-white/10 px-5 py-3">
				{TABS.map((tab) => (
					<button
						key={tab.id}
						type="button"
						data-testid={`library-tab-${tab.id}`}
						aria-pressed={view === tab.id}
						className={tabClass(view === tab.id)}
						onClick={() => setView(tab.id)}
					>
						{t(tab.label)}
					</button>
				))}
				<button
					type="button"
					aria-pressed={view === "settings"}
					data-testid="library-settings-tab"
					className={`ms-auto flex items-center gap-1.5 ${tabClass(view === "settings")}`}
					onClick={() => setView("settings")}
				>
					<Settings size={15} /> {t("library.settings")}
					{payload && ["available", "ready"].includes(payload.update.status) && (
						<span className="rounded-full bg-[#34B27B] px-2 text-xs font-semibold text-black">
							{t("library.update")}
						</span>
					)}
				</button>
				<button
					type="button"
					className={`flex items-center gap-1.5 ${tabClass(false)}`}
					onClick={() => void window.clipkeep.openLibraryDir()}
				>
					<FolderOpen size={15} /> {t("library.openFolder")}
				</button>
			</header>

			<main className="min-h-0 flex-1 overflow-y-auto p-5">
				{view === "settings" ? (
					payload && <SettingsView payload={payload} drive={drive} onChange={setPayload} />
				) : items && shown.length === 0 ? (
					<div className="mx-auto mt-24 max-w-md text-center">
						<Play size={28} className="mx-auto mb-3 text-white/40" />
						<h2 className="text-lg font-semibold">
							{t(
								view === "screenshot"
									? "library.noScreenshots"
									: view === "recording"
										? "library.noRecordings"
										: "library.nothing",
							)}
						</h2>
						{hotkeys && (
							<p className="mt-2 text-sm leading-relaxed text-white/65">
								{t("library.howTo", {
									screenshot: hotkey(hotkeys.screenshotArea),
									record: hotkey(hotkeys.recordArea),
								})}
							</p>
						)}
					</div>
				) : (
					<ul className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-4">
						{shown.map((item) => (
							<LibraryCard key={item.path} item={item} canPin={removesOld} drive={drive} />
						))}
					</ul>
				)}
			</main>
		</div>
	);
}
