import { contrastColor } from "@/clipkeep/annotate/render";
import {
	type AnnotationRegion,
	type ArrowDirection,
	DEFAULT_FIGURE_DATA,
	type FigureData,
	isPinned,
} from "@/components/video-editor/types";
import { getTextAnimationState } from "@/lib/annotationTextAnimation";
import {
	figureOpacity,
	HIGHLIGHT_OPACITY,
	SPOTLIGHT_DIM,
	STEP_FONT_RATIO,
	STEP_OUTLINE_RATIO,
	spotlightRadius,
} from "@/lib/figureStyle";

// Han/Hiragana/Katakana/Hangul code points, to split CJK text at character
// boundaries during wrap (CJK has no word-separating whitespace). Script
// escapes need ES2018+; tsconfig targets ES2020.
const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

type GraphemeSegmenter = {
	segment(value: string): Iterable<{ segment: string }>;
};

type IntlWithSegmenter = typeof Intl & {
	Segmenter?: new (
		locales?: string | string[],
		options?: { granularity?: "grapheme" },
	) => GraphemeSegmenter;
};

const Segmenter = (Intl as IntlWithSegmenter).Segmenter;
const graphemeSegmenter =
	typeof Segmenter === "function" ? new Segmenter(undefined, { granularity: "grapheme" }) : null;

function splitGraphemes(value: string): string[] {
	if (!graphemeSegmenter) return Array.from(value);
	return Array.from(graphemeSegmenter.segment(value), ({ segment }) => segment);
}

function tokenizeForWrap(line: string): string[] {
	// Split Latin on whitespace (kept as its own token) and split CJK runs into
	// individual chars so each is breakable, mirroring the editor's CSS
	// word-break: break-word for CJK.
	const tokens: string[] = [];
	let buffer = "";
	const chars = Array.from(line);
	const flushBuffer = () => {
		if (buffer) {
			tokens.push(...buffer.split(/(\s+)/).filter((s) => s.length > 0));
			buffer = "";
		}
	};
	for (const ch of chars) {
		if (CJK_CHAR.test(ch)) {
			flushBuffer();
			tokens.push(ch);
		} else {
			buffer += ch;
		}
	}
	flushBuffer();
	return tokens;
}

// SVG path data for each arrow direction
const ARROW_PATHS: Record<ArrowDirection, string[]> = {
	up: ["M 50 20 L 50 80", "M 50 20 L 35 35", "M 50 20 L 65 35"],
	down: ["M 50 20 L 50 80", "M 50 80 L 35 65", "M 50 80 L 65 65"],
	left: ["M 80 50 L 20 50", "M 20 50 L 35 35", "M 20 50 L 35 65"],
	right: ["M 20 50 L 80 50", "M 80 50 L 65 35", "M 80 50 L 65 65"],
	"up-right": ["M 25 75 L 75 25", "M 75 25 L 60 30", "M 75 25 L 70 40"],
	"up-left": ["M 75 75 L 25 25", "M 25 25 L 40 30", "M 25 25 L 30 40"],
	"down-right": ["M 25 25 L 75 75", "M 75 75 L 70 60", "M 75 75 L 60 70"],
	"down-left": ["M 75 25 L 25 75", "M 25 75 L 30 60", "M 25 75 L 40 70"],
};

function parseSvgPath(
	pathString: string,
	scaleX: number,
	scaleY: number,
): Array<{ cmd: string; args: number[] }> {
	const commands: Array<{ cmd: string; args: number[] }> = [];
	const parts = pathString.trim().split(/\s+/);

	let i = 0;
	while (i < parts.length) {
		const cmd = parts[i];
		if (cmd === "M" || cmd === "L") {
			const x = parseFloat(parts[i + 1]) * scaleX;
			const y = parseFloat(parts[i + 2]) * scaleY;
			commands.push({ cmd, args: [x, y] });
			i += 3;
		} else {
			i++;
		}
	}

	return commands;
}

function renderArrow(
	ctx: CanvasRenderingContext2D,
	direction: ArrowDirection,
	color: string,
	strokeWidth: number,
	x: number,
	y: number,
	width: number,
	height: number,
	_scaleFactor: number,
) {
	const paths = ARROW_PATHS[direction];
	if (!paths) return;

	ctx.save();
	ctx.translate(x, y);

	const padding = 8 * _scaleFactor;
	const availableWidth = Math.max(0, width - padding * 2);
	const availableHeight = Math.max(0, height - padding * 2);

	const scale = Math.min(availableWidth / 100, availableHeight / 100);

	const offsetX = padding + (availableWidth - 100 * scale) / 2;
	const offsetY = padding + (availableHeight - 100 * scale) / 2;

	ctx.translate(offsetX, offsetY);

	ctx.shadowColor = "rgba(0, 0, 0, 0.3)";
	ctx.shadowBlur = 8 * scale;
	ctx.shadowOffsetX = 0;
	ctx.shadowOffsetY = 4 * scale;

	ctx.strokeStyle = color;
	ctx.lineWidth = strokeWidth * scale;
	ctx.lineCap = "round";
	ctx.lineJoin = "round";

	// One shape so shadows/strokes don't overlap
	ctx.beginPath();

	for (const pathString of paths) {
		const commands = parseSvgPath(pathString, scale, scale);

		for (const { cmd, args } of commands) {
			if (cmd === "M") {
				ctx.moveTo(args[0], args[1]);
			} else if (cmd === "L") {
				ctx.lineTo(args[0], args[1]);
			}
		}
	}

	ctx.stroke();

	ctx.restore();
}

/** Canvas twin of the preview's `FigureShape`. */
function drawFigure(
	ctx: CanvasRenderingContext2D,
	figure: FigureData,
	x: number,
	y: number,
	width: number,
	height: number,
	scaleFactor: number,
) {
	const { color, strokeWidth } = { ...DEFAULT_FIGURE_DATA, ...figure };
	const stroke = strokeWidth * scaleFactor;
	const centerX = x + width / 2;
	const centerY = y + height / 2;
	ctx.save();
	ctx.strokeStyle = color;
	ctx.fillStyle = color;
	ctx.lineWidth = stroke;
	ctx.beginPath();
	switch (figure.kind) {
		case "rectangle":
			ctx.roundRect(
				x + stroke / 2,
				y + stroke / 2,
				Math.max(0, width - stroke),
				Math.max(0, height - stroke),
				stroke * 1.5,
			);
			ctx.stroke();
			break;
		case "ellipse":
			ctx.ellipse(
				centerX,
				centerY,
				Math.max(0, (width - stroke) / 2),
				Math.max(0, (height - stroke) / 2),
				0,
				0,
				Math.PI * 2,
			);
			ctx.stroke();
			break;
		case "highlight":
			ctx.globalAlpha *= HIGHLIGHT_OPACITY;
			ctx.fillRect(x, y, width, height);
			break;
		case "step": {
			const radius = Math.min(width, height) / 2;
			const outline = radius * STEP_OUTLINE_RATIO;
			ctx.arc(centerX, centerY, Math.max(0, radius - outline / 2), 0, Math.PI * 2);
			ctx.fill();
			ctx.strokeStyle = "#ffffff";
			ctx.lineWidth = outline;
			ctx.stroke();
			const fontSize = radius * STEP_FONT_RATIO;
			ctx.fillStyle = contrastColor(color);
			ctx.font = `600 ${fontSize}px Inter, sans-serif`;
			ctx.textAlign = "center";
			ctx.textBaseline = "alphabetic";
			ctx.fillText(String(figure.number ?? 1), centerX, centerY + fontSize * 0.36);
			break;
		}
		case "spotlight": {
			// Far beyond the picture on every side, so a zoomed-in one still dims to the edges.
			const reach = Math.max(ctx.canvas.width, ctx.canvas.height) * 10;
			ctx.rect(x - reach, y - reach, width + reach * 2, height + reach * 2);
			ctx.roundRect(x, y, width, height, spotlightRadius(width, height));
			ctx.fillStyle = SPOTLIGHT_DIM;
			ctx.fill("evenodd");
			break;
		}
		default:
			renderArrow(ctx, figure.arrowDirection, color, strokeWidth, x, y, width, height, scaleFactor);
	}
	ctx.restore();
}

function renderText(
	ctx: CanvasRenderingContext2D,
	annotation: AnnotationRegion,
	x: number,
	y: number,
	width: number,
	height: number,
	scaleFactor: number,
	currentTimeMs: number,
) {
	const style = annotation.style;
	const animationState = getTextAnimationState(annotation, currentTimeMs);

	ctx.save();

	const transformOriginX = x + width / 2;
	const transformOriginY = y + height / 2;
	ctx.translate(transformOriginX, transformOriginY);
	ctx.translate(animationState.translateX * scaleFactor, animationState.translateY * scaleFactor);
	ctx.scale(animationState.scale, animationState.scale);
	ctx.translate(-transformOriginX, -transformOriginY);
	ctx.globalAlpha *= animationState.opacity;

	// Clip to box bounds, matching editor's overflow: hidden
	ctx.beginPath();
	ctx.rect(x, y, width, height);
	ctx.clip();

	const fontWeight = style.fontWeight === "bold" ? "bold" : "normal";
	const fontStyle = style.fontStyle === "italic" ? "italic" : "normal";
	const scaledFontSize = style.fontSize * scaleFactor;
	ctx.font = `${fontStyle} ${fontWeight} ${scaledFontSize}px ${style.fontFamily}`;
	ctx.textBaseline = "middle";

	const containerPadding = 8 * scaleFactor;

	let textX = x;
	let textY = y + height / 2;

	if (style.textAlign === "center") {
		textX = x + width / 2;
		ctx.textAlign = "center";
	} else if (style.textAlign === "right") {
		textX = x + width - containerPadding;
		ctx.textAlign = "right";
	} else {
		textX = x + containerPadding;
		ctx.textAlign = "left";
	}

	const availableWidth = width - containerPadding * 2;
	const rawLines = annotation.content.split("\n");
	const lines: string[] = [];
	for (const rawLine of rawLines) {
		if (!rawLine) {
			lines.push("");
			continue;
		}
		const tokens = tokenizeForWrap(rawLine);
		let current = "";
		for (const token of tokens) {
			const test = current + token;
			if (current && ctx.measureText(test).width > availableWidth) {
				lines.push(current);
				current = token.trimStart();
			} else {
				current = test;
			}
		}
		if (current) lines.push(current);
	}
	const lineHeight = scaledFontSize * 1.4;

	const startY = textY - ((lines.length - 1) * lineHeight) / 2;

	lines.forEach((line, index) => {
		const currentY = startY + index * lineHeight;
		const revealProgress = animationState.revealProgress;
		const graphemes = splitGraphemes(line);
		const visibleCount = Math.ceil(graphemes.length * revealProgress);
		const visibleLine = revealProgress >= 1 ? line : graphemes.slice(0, visibleCount).join("");
		if (!visibleLine && revealProgress < 1) return;

		const previousAlign = ctx.textAlign;
		const fullMetrics = ctx.measureText(line);
		let startX = textX;

		if (ctx.textAlign === "center") {
			startX = textX - fullMetrics.width / 2;
			ctx.textAlign = "left";
		} else if (ctx.textAlign === "right" || ctx.textAlign === "end") {
			startX = textX - fullMetrics.width;
			ctx.textAlign = "left";
		}

		if (style.backgroundColor && style.backgroundColor !== "transparent") {
			const metrics = ctx.measureText(visibleLine);
			const verticalPadding = scaledFontSize * 0.1;
			const horizontalPadding = scaledFontSize * 0.2;
			const borderRadius = 4 * scaleFactor;

			let bgX = startX - horizontalPadding;
			const bgWidth = metrics.width + horizontalPadding * 2;

			const contentHeight = scaledFontSize * 1.4;
			const bgHeight = contentHeight + verticalPadding * 2;
			const bgY = currentY - bgHeight / 2;

			if (previousAlign === "left" || previousAlign === "start") {
				bgX = textX - horizontalPadding;
			}

			ctx.fillStyle = style.backgroundColor;
			ctx.beginPath();
			ctx.roundRect(bgX, bgY, bgWidth, bgHeight, borderRadius);
			ctx.fill();
		}

		ctx.fillStyle = style.color;
		ctx.fillText(visibleLine, startX, currentY);

		if (style.textDecoration === "underline") {
			const metrics = ctx.measureText(visibleLine);
			let underlineX = startX;
			const underlineY = currentY + scaledFontSize * 0.15;

			if (previousAlign === "left" || previousAlign === "start") {
				underlineX = textX;
			}

			ctx.strokeStyle = style.color;
			ctx.lineWidth = Math.max(1, scaledFontSize / 16);
			ctx.beginPath();
			ctx.moveTo(underlineX, underlineY);
			ctx.lineTo(underlineX + metrics.width, underlineY);
			ctx.stroke();
		}

		ctx.textAlign = previousAlign;
	});

	ctx.restore();
}

async function renderImage(
	ctx: CanvasRenderingContext2D,
	annotation: AnnotationRegion,
	x: number,
	y: number,
	width: number,
	height: number,
): Promise<void> {
	if (!annotation.content || !annotation.content.startsWith("data:image")) {
		return;
	}

	return new Promise((resolve) => {
		const img = new Image();
		img.onload = () => {
			// Contain within bounds, preserving aspect ratio
			const imgAspect = img.width / img.height;
			const boxAspect = width / height;

			let drawWidth = width;
			let drawHeight = height;
			let drawX = x;
			let drawY = y;

			if (imgAspect > boxAspect) {
				drawHeight = width / imgAspect;
				drawY = y + (height - drawHeight) / 2;
			} else {
				drawWidth = height * imgAspect;
				drawX = x + (width - drawWidth) / 2;
			}

			ctx.drawImage(img, drawX, drawY, drawWidth, drawHeight);
			resolve();
		};
		img.onerror = () => {
			console.error("[AnnotationRenderer] Failed to load image annotation");
			resolve();
		};
		img.src = annotation.content;
	});
}

export async function renderAnnotations(
	ctx: CanvasRenderingContext2D,
	annotations: AnnotationRegion[],
	canvasWidth: number,
	canvasHeight: number,
	currentTimeMs: number,
	scaleFactor: number = 1.0,
	/** Where the zoom currently puts the picture. Pinned annotations move with it. */
	camera: { x: number; y: number; scale: number } = { x: 0, y: 0, scale: 1 },
): Promise<void> {
	const activeAnnotations = annotations.filter(
		(ann) => currentTimeMs >= ann.startMs && currentTimeMs < ann.endMs,
	);

	// Pinned ones go underneath, then lower z-index first so higher draws on top
	const sortedAnnotations = [...activeAnnotations].sort(
		(a, b) => Number(isPinned(b)) - Number(isPinned(a)) || a.zIndex - b.zIndex,
	);

	for (const annotation of sortedAnnotations) {
		ctx.save();
		if (isPinned(annotation)) {
			ctx.translate(camera.x, camera.y);
			ctx.scale(camera.scale, camera.scale);
		}
		const x = (annotation.position.x / 100) * canvasWidth;
		const y = (annotation.position.y / 100) * canvasHeight;
		const width = (annotation.size.width / 100) * canvasWidth;
		const height = (annotation.size.height / 100) * canvasHeight;

		switch (annotation.type) {
			case "text":
				renderText(ctx, annotation, x, y, width, height, scaleFactor, currentTimeMs);
				break;

			case "image":
				await renderImage(ctx, annotation, x, y, width, height);
				break;

			case "figure":
				if (annotation.figureData) {
					ctx.globalAlpha *= figureOpacity(annotation.startMs, annotation.endMs, currentTimeMs);
					drawFigure(ctx, annotation.figureData, x, y, width, height, scaleFactor);
				}
				break;

			// Blurs are part of the video picture and are drawn by BlurLayer.
			case "blur":
				break;
		}
		ctx.restore();
	}
}
