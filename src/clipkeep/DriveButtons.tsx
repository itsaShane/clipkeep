import { CloudUpload, ExternalLink, Link, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useScopedT } from "@/contexts/I18nContext";
import type { ActionResult, DriveState, UploadStep } from "./types";

export function useDrive(): DriveState | null {
	const [drive, setDrive] = useState<DriveState | null>(null);
	useEffect(() => {
		const read = () => void window.clipkeep.driveState().then(setDrive);
		read();
		return window.clipkeep.onDriveChanged(read);
	}, []);
	return drive;
}

/** For a big window, which shouldn't be drawn again for every bit of progress. */
export function useDriveIsOn(): boolean {
	const [isOn, setIsOn] = useState(false);
	useEffect(() => {
		const read = () =>
			void window.clipkeep.driveState().then(({ status }) => setIsOn(status === "on"));
		read();
		return window.clipkeep.onDriveChanged(read);
	}, []);
	return isOn;
}

/** In a message of the video editor, for an export that isn't in the library. */
export function ExportUpload({ path }: { path: string }) {
	return (
		<div className="mt-2 w-72">
			<DriveButtons
				path={path}
				drive={useDrive()}
				className="flex items-center justify-center gap-1.5 rounded-md bg-white/10 px-2 py-1.5 text-xs font-medium text-white/90 hover:bg-white/20"
				onResult={({ success, error }, done) => {
					if (!success) toast.error(error);
					else if (done) toast.success(done);
				}}
			/>
		</div>
	);
}

/** Upload one capture, see how far it is, and get its link. Nothing while no account is connected. */
export function DriveButtons({
	path,
	drive,
	label,
	className,
	onResult,
}: {
	path: string;
	drive: DriveState | null;
	/** For the button that starts it, when that isn't just "Upload to Drive". */
	label?: string;
	className: string;
	onResult: (result: ActionResult, done?: string) => void;
}) {
	const t = useScopedT("clipkeep");
	const tc = useScopedT("common");
	if (drive?.status !== "on" && drive?.status !== "lost") return null;
	const upload = drive.uploads[path];
	const step = async (name: UploadStep, done?: string) =>
		onResult(await window.clipkeep.uploadStep(path, name), done);

	if (upload?.status === "done") {
		return (
			<div className="flex gap-2">
				<button
					type="button"
					data-testid="drive-link"
					className={`${className} flex-1`}
					onClick={() => void step("copyLink", t("drive.linkCopied"))}
				>
					<Link size={14} /> {t("drive.copyLink")}
				</button>
				<button
					type="button"
					data-testid="drive-open"
					className={`${className} flex-1`}
					onClick={() => void step("open")}
				>
					<ExternalLink size={14} /> {t("drive.openInDrive")}
				</button>
			</div>
		);
	}
	if (upload?.status === "waiting" || upload?.status === "uploading") {
		return (
			<div className="flex items-center gap-2 text-xs text-white/80">
				<div role="status" data-testid="drive-progress" className="min-w-0 flex-1">
					{drive.status === "lost"
						? t("drive.lost")
						: upload.status === "waiting"
							? t(drive.isPaused ? "drive.retrying" : "drive.waiting")
							: t("drive.uploading", { percent: upload.percent })}
				</div>
				<button
					type="button"
					data-testid="drive-cancel"
					className={`${className} px-3`}
					onClick={() => void step("cancel")}
				>
					<X size={14} /> {tc("actions.cancel")}
				</button>
			</div>
		);
	}
	if (drive.status === "lost") return null;
	return (
		<div className="flex items-center gap-2">
			{upload?.status === "failed" && (
				<div role="alert" className="min-w-0 flex-1 text-xs text-amber-300">
					{upload.error ?? t("drive.failed")}
				</div>
			)}
			<button
				type="button"
				data-testid="drive-upload"
				className={`${className} ${upload ? "shrink-0 px-3" : "flex-1"}`}
				onClick={() => void step("upload")}
			>
				<CloudUpload size={14} /> {upload ? t("updates.tryAgain") : (label ?? t("drive.upload"))}
			</button>
		</div>
	);
}
