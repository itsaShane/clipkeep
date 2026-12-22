/** Looks shared by the editor preview and the exporter, so a shape exports as it was previewed. */
export const HIGHLIGHT_OPACITY = 0.35;
export const SPOTLIGHT_DIM = "rgba(0, 0, 0, 0.6)";
export const STEP_FONT_RATIO = 1.1;
export const STEP_OUTLINE_RATIO = 0.12;

export const spotlightRadius = (width: number, height: number) => Math.min(width, height) * 0.06;

const FADE_MS = 180;

/** Shapes ease in and out, because a spotlight that snaps on reads as a flicker. */
export function figureOpacity(startMs: number, endMs: number, timeMs: number): number {
	const fade = Math.min(FADE_MS, (endMs - startMs) / 3);
	if (fade <= 0) return 1;
	return Math.max(0, Math.min(1, (timeMs - startMs) / fade, (endMs - timeMs) / fade));
}
