import { contrastColor } from "@/clipkeep/annotate/render";
import {
	HIGHLIGHT_OPACITY,
	SPOTLIGHT_DIM,
	STEP_FONT_RATIO,
	STEP_OUTLINE_RATIO,
	spotlightRadius,
} from "@/lib/figureStyle";
import { getArrowComponent } from "./ArrowSvgs";
import { DEFAULT_FIGURE_DATA, type FigureData } from "./types";

/** Preview of a shape. `drawFigure` in the exporter draws the same thing on a canvas. */
export function FigureShape({
	figure,
	width,
	height,
}: {
	figure: FigureData;
	width: number;
	height: number;
}) {
	const { color, strokeWidth } = { ...DEFAULT_FIGURE_DATA, ...figure };
	const half = strokeWidth / 2;

	switch (figure.kind) {
		case "rectangle":
			return (
				<div
					className="h-full w-full"
					style={{ border: `${strokeWidth}px solid ${color}`, borderRadius: strokeWidth * 2 }}
				/>
			);
		case "ellipse":
			return (
				<svg className="h-full w-full" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
					<ellipse
						cx={width / 2}
						cy={height / 2}
						rx={Math.max(0, width / 2 - half)}
						ry={Math.max(0, height / 2 - half)}
						fill="none"
						stroke={color}
						strokeWidth={strokeWidth}
					/>
				</svg>
			);
		case "highlight":
			return (
				<div
					className="h-full w-full"
					style={{ backgroundColor: color, opacity: HIGHLIGHT_OPACITY }}
				/>
			);
		case "step": {
			const radius = Math.min(width, height) / 2;
			const outline = radius * STEP_OUTLINE_RATIO;
			return (
				<svg className="h-full w-full" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
					<circle
						cx={width / 2}
						cy={height / 2}
						r={Math.max(0, radius - outline / 2)}
						fill={color}
						stroke="#ffffff"
						strokeWidth={outline}
					/>
					<text
						x={width / 2}
						y={height / 2}
						dy="0.36em"
						textAnchor="middle"
						fill={contrastColor(color)}
						fontFamily="Inter, sans-serif"
						fontWeight={600}
						fontSize={radius * STEP_FONT_RATIO}
					>
						{figure.number ?? 1}
					</text>
				</svg>
			);
		}
		case "spotlight":
			return (
				<div
					className="pointer-events-none h-full w-full"
					style={{
						borderRadius: spotlightRadius(width, height),
						boxShadow: `0 0 0 9999px ${SPOTLIGHT_DIM}`,
					}}
				/>
			);
		default: {
			const Arrow = getArrowComponent(figure.arrowDirection);
			return (
				<div className="flex h-full w-full items-center justify-center p-2">
					<Arrow color={color} strokeWidth={strokeWidth} />
				</div>
			);
		}
	}
}
