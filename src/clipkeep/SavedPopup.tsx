import { Copy, FolderOpen, Pencil, Play, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import { directionOf } from "@/i18n/loader";
import { DriveButtons, useDrive } from "./DriveButtons";
import { toFileUrl } from "./fileUrl";
import type { ActionResult, PopupData } from "./types";

/** How long it stays, from when it opens, the mouse leaves it or its upload is done. */
const DISMISS_AFTER_MS = { screenshot: 3_000, recording: 12_000 };

export function SavedPopup() {
	const { locale } = useI18n();
	const t = useScopedT("clipkeep");
	const tc = useScopedT("common");
	const [data, setData] = useState<PopupData | null>(null);
	const [held, setHeld] = useState(false);
	/** Someone who uses the keyboard here gets longer, from each key on. */
	const [keys, setKeys] = useState(0);
	const [notice, setNotice] = useState<string | null>(null);
	const drive = useDrive();
	const upload = drive?.uploads[data?.path ?? ""]?.status;
	// It doesn't stay for hours when there is no internet.
	const isSending =
		upload === "uploading" || (upload === "waiting" && drive?.status === "on" && !drive.isPaused);

	const kind = data?.kind;

	useEffect(() => {
		const count = () => setKeys((before) => before + 1);
		window.addEventListener("keydown", count);
		return () => window.removeEventListener("keydown", count);
	}, []);

	useEffect(() => {
		void window.clipkeep.popupData().then(setData);
	}, []);

	useEffect(() => {
		// An upload goes on without the popup, but its link is shown here.
		if (!kind || held || isSending) return;
		const wait = DISMISS_AFTER_MS[keys > 0 ? "recording" : kind];
		const timer = window.setTimeout(() => window.clipkeep.popupClose(), wait);
		return () => window.clearTimeout(timer);
	}, [kind, held, isSending, keys]);

	if (!data) return null;

	const run = async (work: Promise<ActionResult>, done?: string) => {
		const result = await work;
		if (!result.success) {
			if (result.error) setNotice(result.error);
			return;
		}
		if (done) setNotice(done);
		else window.clipkeep.popupClose();
	};

	const isRecording = data.kind === "recording";
	const status = notice ?? t(data.copied ? "popup.savedCopied" : "popup.saved");
	const buttonClass =
		"flex h-9 items-center justify-center gap-1.5 rounded-lg bg-white/[0.07] text-xs font-medium text-white/90 transition-colors hover:bg-white/[0.14] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#34B27B]";

	return (
		<div
			data-testid="saved-popup"
			dir={directionOf(locale)}
			className="flex h-screen flex-col bg-[#111318] p-3 text-white"
			onPointerEnter={() => setHeld(true)}
			onPointerLeave={() => setHeld(false)}
		>
			<div className="mb-2 flex items-start gap-2">
				<div className="min-w-0 flex-1">
					<div className="truncate text-sm font-semibold" title={data.name}>
						{data.name}
					</div>
					<div role="status" className="truncate text-xs text-white/65" title={status}>
						{status}
					</div>
				</div>
				<button
					type="button"
					aria-label={tc("actions.close")}
					className="rounded-md p-1 text-white/60 hover:bg-white/10 hover:text-white"
					onClick={() => window.clipkeep.popupClose()}
				>
					<X size={16} />
				</button>
			</div>

			<div
				draggable
				onDragStart={(event) => {
					event.preventDefault();
					window.clipkeep.dragItem(data.path);
				}}
				title={t("popup.drag")}
				className="mb-2 flex min-h-0 flex-1 cursor-grab items-center justify-center overflow-hidden rounded-lg bg-black/50"
			>
				{isRecording ? (
					<video
						src={`${toFileUrl(data.path)}#t=0.1`}
						muted
						preload="metadata"
						className="pointer-events-none max-h-full max-w-full"
					/>
				) : (
					data.thumbnail && (
						<img
							src={data.thumbnail}
							alt=""
							className="pointer-events-none max-h-full max-w-full"
						/>
					)
				)}
			</div>

			{data.hasWebcam && <p className="mb-2 text-xs text-white/65">{t("popup.webcamSeparate")}</p>}

			<div className="grid grid-cols-2 gap-2">
				<button
					type="button"
					data-testid="popup-edit"
					className={`${buttonClass} !bg-[#34B27B] !text-[#06150e] hover:!bg-[#45c98e]`}
					onClick={() => void run(window.clipkeep.editItem(data.path))}
				>
					<Pencil size={14} /> {t(isRecording ? "popup.openInEditor" : "library.annotate")}
				</button>
				<button
					type="button"
					data-testid="popup-copy"
					className={buttonClass}
					onClick={() => void run(window.clipkeep.copyItem(data.path), t("library.copied"))}
				>
					<Copy size={14} /> {t(isRecording ? "popup.copyVideo" : "popup.copyImage")}
				</button>
			</div>
			<div className="mt-2 empty:hidden">
				<DriveButtons
					path={data.path}
					drive={drive}
					label={data.hasWebcam ? t("drive.uploadNoWebcam") : undefined}
					className={buttonClass}
					onResult={(result, done) => {
						if (!result.success) setNotice(result.error ?? t("drive.failed"));
						else if (done) setNotice(done);
					}}
				/>
			</div>
			<div className="mt-2 grid grid-cols-3 gap-2">
				<button
					type="button"
					className={buttonClass}
					onClick={() => void run(window.clipkeep.openItem(data.path))}
				>
					<Play size={14} /> {t(isRecording ? "popup.play" : "popup.view")}
				</button>
				<button
					type="button"
					className={buttonClass}
					onClick={() => void run(window.clipkeep.revealItem(data.path))}
				>
					<FolderOpen size={14} /> {t("popup.folder")}
				</button>
				<button
					type="button"
					data-testid="popup-delete"
					className={`${buttonClass} hover:bg-red-500/25`}
					onClick={() => void run(window.clipkeep.trashItem(data.path))}
				>
					<Trash2 size={14} /> {tc("actions.delete")}
				</button>
			</div>
		</div>
	);
}
