import {
	type BlurColor,
	type BlurData,
	type BlurShape,
	type BlurType,
	DEFAULT_BLUR_DATA,
	MAX_BLUR_BLOCK_SIZE,
	MIN_BLUR_BLOCK_SIZE,
} from "@/components/video-editor/types";

/** Read blur settings from a project file, replacing anything missing or unknown. */
export function normalizeBlurData(value: unknown): BlurData {
	const raw = (value && typeof value === "object" ? value : {}) as Partial<
		Record<keyof BlurData, unknown>
	>;
	const pick = <T extends string>(candidate: unknown, allowed: readonly T[], fallback: T): T =>
		allowed.find((option) => option === candidate) ?? fallback;
	const blockSize =
		typeof raw.blockSize === "number" && Number.isFinite(raw.blockSize)
			? raw.blockSize
			: DEFAULT_BLUR_DATA.blockSize;
	return {
		type: pick<BlurType>(raw.type, ["blur", "mosaic", "solid"], DEFAULT_BLUR_DATA.type),
		shape: pick<BlurShape>(raw.shape, ["rectangle", "oval"], DEFAULT_BLUR_DATA.shape),
		color: pick<BlurColor>(raw.color, ["black", "white"], DEFAULT_BLUR_DATA.color),
		blockSize: Math.min(MAX_BLUR_BLOCK_SIZE, Math.max(MIN_BLUR_BLOCK_SIZE, blockSize)),
	};
}

/**
 * Strength is in pixels of the recording. It grows on tall recordings, where text has more pixels,
 * but never shrinks on short ones: a small area of the screen has text just as big as the whole.
 */
export function blurBlockPx(blurData: BlurData | undefined, sourceHeight: number): number {
	const { blockSize } = normalizeBlurData(blurData);
	return blockSize * Math.max(1, sourceHeight / 1080);
}
