import { Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { useScopedT } from "@/contexts/I18nContext";
import { cn } from "@/lib/utils";
import {
	type AnnotationRegion,
	type BlurData,
	type BlurType,
	DEFAULT_BLUR_DATA,
	MAX_BLUR_BLOCK_SIZE,
	MIN_BLUR_BLOCK_SIZE,
} from "./types";

interface BlurSettingsPanelProps {
	blurRegion: AnnotationRegion;
	onBlurDataChange: (blurData: BlurData) => void;
	onBlurDataCommit: () => void;
	onFollowChange: (follows: boolean) => void;
	onKeyframeDelete: (timeMs: number) => void;
	onCoverWholeVideo: () => void;
	onSeek: (timeMs: number) => void;
	onDelete: () => void;
}

const STYLES: Array<{ type: BlurType; labelKey: string }> = [
	{ type: "blur", labelKey: "annotate.blur" },
	{ type: "mosaic", labelKey: "editor.pixelate" },
	{ type: "solid", labelKey: "editor.solid" },
];

function formatTime(timeMs: number): string {
	const minutes = Math.floor(timeMs / 60_000);
	const seconds = ((timeMs % 60_000) / 1000).toFixed(1).padStart(4, "0");
	return `${minutes}:${seconds}`;
}

const choice = (active: boolean) =>
	cn(
		"h-10 rounded-lg border text-xs font-medium transition-all",
		active
			? "bg-[#34B27B] border-[#34B27B] text-white"
			: "bg-white/5 border-white/10 text-slate-200 hover:bg-white/10 hover:border-white/20",
	);
const label = "text-xs font-medium text-slate-300 mb-2 block";

export function BlurSettingsPanel({
	blurRegion,
	onBlurDataChange,
	onBlurDataCommit,
	onFollowChange,
	onKeyframeDelete,
	onCoverWholeVideo,
	onSeek,
	onDelete,
}: BlurSettingsPanelProps) {
	const t = useScopedT("settings");
	const tk = useScopedT("clipkeep");
	const data = blurRegion.blurData ?? DEFAULT_BLUR_DATA;
	const points = blurRegion.keyframes;
	const set = (patch: Partial<BlurData>) => {
		onBlurDataChange({ ...data, ...patch });
		onBlurDataCommit();
	};

	return (
		<div className="min-w-0 p-4 flex flex-col gap-5 h-full overflow-y-auto custom-scrollbar">
			<div className="text-xl font-semibold text-slate-100">{t("annotation.typeBlur")}</div>

			<div>
				<span className={label}>{tk("editor.style")}</span>
				<div className="grid grid-cols-3 gap-2">
					{STYLES.map((style) => (
						<button
							key={style.type}
							type="button"
							aria-pressed={data.type === style.type}
							className={choice(data.type === style.type)}
							onClick={() => set({ type: style.type })}
						>
							{tk(style.labelKey)}
						</button>
					))}
				</div>
				<p className="mt-2 text-xs leading-relaxed text-slate-400">{tk("editor.solidHint")}</p>
			</div>

			<div>
				<span className={label}>{tk("editor.shape")}</span>
				<div className="grid grid-cols-2 gap-2">
					{(["rectangle", "oval"] as const).map((shape) => (
						<button
							key={shape}
							type="button"
							aria-pressed={data.shape === shape}
							className={choice(data.shape === shape)}
							onClick={() => set({ shape })}
						>
							{t(shape === "oval" ? "annotation.blurShapeOval" : "annotation.blurShapeRectangle")}
						</button>
					))}
				</div>
			</div>

			{data.type === "solid" ? (
				<div>
					<span className={label}>{t("annotation.blurColor")}</span>
					<div className="grid grid-cols-2 gap-2">
						{(["black", "white"] as const).map((color) => (
							<button
								key={color}
								type="button"
								aria-pressed={data.color === color}
								className={choice(data.color === color)}
								onClick={() => set({ color })}
							>
								{t(color === "black" ? "annotation.blurColorBlack" : "annotation.blurColorWhite")}
							</button>
						))}
					</div>
				</div>
			) : (
				<div>
					<span className={label}>{tk("editor.strength")}</span>
					<Slider
						aria-label={tk("editor.strength")}
						value={[data.blockSize]}
						onValueChange={([blockSize]) => onBlurDataChange({ ...data, blockSize })}
						onValueCommit={onBlurDataCommit}
						min={MIN_BLUR_BLOCK_SIZE}
						max={MAX_BLUR_BLOCK_SIZE}
						step={1}
					/>
				</div>
			)}

			<div>
				<div className="flex items-center justify-between gap-3">
					<label htmlFor="blur-follow" className="text-xs font-medium text-slate-200">
						{tk("editor.follow")}
					</label>
					<Switch
						id="blur-follow"
						data-testid="blur-follow"
						checked={Boolean(points)}
						onCheckedChange={onFollowChange}
					/>
				</div>
				<p className="mt-2 text-xs leading-relaxed text-slate-400">
					{tk(points ? "editor.followOn" : "editor.followOff")}
				</p>
				{points && (
					<ul className="mt-2 flex flex-wrap gap-1.5">
						{points.map((point) => (
							<li
								key={point.timeMs}
								className="flex items-center rounded-md border border-white/10 bg-white/5 text-xs"
							>
								<button
									type="button"
									title={tk("editor.goToPoint")}
									className="px-2 py-1 tabular-nums text-slate-200 hover:text-white"
									onClick={() => onSeek(point.timeMs)}
								>
									{formatTime(point.timeMs)}
								</button>
								{points.length > 1 && (
									<button
										type="button"
										aria-label={tk("editor.removePoint", { time: formatTime(point.timeMs) })}
										className="pr-1.5 text-slate-400 hover:text-red-400"
										onClick={() => onKeyframeDelete(point.timeMs)}
									>
										<X className="h-3 w-3" />
									</button>
								)}
							</li>
						))}
					</ul>
				)}
			</div>

			<div className="space-y-2">
				<Button
					onClick={onCoverWholeVideo}
					variant="outline"
					size="sm"
					className="w-full bg-white/5 text-slate-200 border border-white/10 hover:bg-white/10 hover:border-white/20"
				>
					{tk("editor.wholeVideo")}
				</Button>
				<Button
					onClick={onDelete}
					variant="destructive"
					size="sm"
					className="w-full gap-2 bg-red-500/10 text-red-400 border border-red-500/20 hover:bg-red-500/20 hover:border-red-500/30 transition-all"
				>
					<Trash2 className="w-4 h-4" />
					{t("annotation.deleteAnnotation")}
				</Button>
			</div>
		</div>
	);
}
