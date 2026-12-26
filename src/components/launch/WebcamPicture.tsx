import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useScopedT } from "@/contexts/I18nContext";
import type { WebcamTrouble } from "../../hooks/useScreenRecorder";

interface Props {
	/** Null while the camera is starting. */
	stream: MediaStream | null;
	/** Why there is no picture, and nothing of the webcam in a recording either. */
	trouble: WebcamTrouble | null;
	onRetry: () => void;
	recording: boolean;
	shownWhileRecording: boolean;
	onShowWhileRecording: (show: boolean) => void;
}

/** What the webcam sees. Like the recorder bar it sits on, it stays out of the recording itself. */
export function WebcamPicture({
	stream,
	trouble,
	onRetry,
	recording,
	shownWhileRecording,
	onShowWhileRecording,
}: Props) {
	const t = useScopedT("clipkeep");
	const videoRef = useRef<HTMLVideoElement>(null);
	useEffect(() => {
		if (videoRef.current) videoRef.current.srcObject = stream;
	}, [stream]);

	return (
		<div
			data-testid="webcam-picture"
			className="relative overflow-hidden rounded-xl border border-white/[0.12] bg-[#0b0c10] shadow-[0_18px_42px_rgba(0,0,0,0.4)]"
		>
			<video
				ref={videoRef}
				autoPlay
				muted
				playsInline
				className="block h-[108px] w-[192px] object-cover"
			/>
			{!stream && (
				<div className="absolute inset-x-0 top-0 flex h-[108px] flex-col items-center justify-center gap-2 px-4 text-center text-[11px] text-white/70">
					{t(`webcam.${trouble ?? "starting"}`)}
					{trouble && recording && <strong>{t("webcam.notRecorded")}</strong>}
					{trouble && !recording && (
						<button
							type="button"
							onClick={onRetry}
							className="rounded-md bg-white/10 px-2 py-1 text-white hover:bg-white/20"
						>
							{t("webcam.tryAgain")}
						</button>
					)}
				</div>
			)}
			{recording && trouble ? null : recording ? (
				<button
					type="button"
					title={t("webcam.hideHint")}
					aria-label={t("webcam.hide")}
					onClick={() => onShowWhileRecording(false)}
					className="absolute right-1.5 top-1.5 rounded-full bg-black/60 p-1 text-white/80 hover:bg-black/80 hover:text-white"
				>
					<X size={12} />
				</button>
			) : (
				<label className="flex cursor-pointer items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-white/75">
					<input
						type="checkbox"
						checked={shownWhileRecording}
						onChange={(event) => onShowWhileRecording(event.target.checked)}
						className="accent-[#34B27B]"
					/>
					{t("webcam.showWhileRecording")}
				</label>
			)}
		</div>
	);
}
