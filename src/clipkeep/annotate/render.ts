import { say } from "@/i18n/loader";
import type { Rect } from "../types";
import {
	type AnnotationDoc,
	type BoxShape,
	cutShapes,
	cutStarts,
	isBox,
	isLine,
	isPath,
	type LineShape,
	type MeasureText,
	type Picture,
	type Shape,
	type Sheet,
	screenshotAt,
	TEXT_LINE_HEIGHT,
	type TextShape,
} from "./model";

export const FONT_STACK = 'system-ui, "Segoe UI", -apple-system, sans-serif';
export const textFont = (size: number) => `600 ${size}px ${FONT_STACK}`;

type Ctx = CanvasRenderingContext2D;

/** Black or white, whichever reads better on the given #rrggbb colour. */
export function contrastColor(hex: string): string {
	const value = Number.parseInt(hex.slice(1), 16);
	const luminance =
		0.299 * ((value >> 16) & 255) + 0.587 * ((value >> 8) & 255) + 0.114 * (value & 255);
	return luminance > 150 ? "#111318" : "#ffffff";
}

/**
 * Size of one mosaic block. Blocks taller than a line of text average whole words together, so
 * the original can't be worked back out the way it can from a fine mosaic.
 */
export function mosaicBlockSize(rect: Rect, imageShortSide: number): number {
	const shortSide = Math.min(rect.width, rect.height);
	return Math.max(10, Math.min(shortSide / 2.5, imageShortSide / 28));
}

let scratch: HTMLCanvasElement | null = null;

const blockSizeOf = (box: BoxShape, sheet: Sheet) =>
	Math.max(box.minBlock ?? 0, mosaicBlockSize(box, sheet.shortSide));

function drawMosaic(ctx: Ctx, sheet: Sheet, rect: BoxShape) {
	const image = sheet.picture;
	const x = Math.max(0, Math.floor(rect.x));
	const y = Math.max(0, Math.floor(rect.y));
	const width = Math.min(image.width, Math.ceil(rect.x + rect.width)) - x;
	const height = Math.min(image.height, Math.ceil(rect.y + rect.height)) - y;
	if (width < 1 || height < 1) return;

	const block = blockSizeOf(rect, sheet);
	const columns = Math.max(1, Math.round(width / block));
	const rows = Math.max(1, Math.round(height / block));
	scratch ??= document.createElement("canvas");
	scratch.width = columns;
	scratch.height = rows;
	const small = scratch.getContext("2d");
	if (!small) return;
	small.imageSmoothingEnabled = true;
	small.imageSmoothingQuality = "high";
	small.drawImage(image, x, y, width, height, 0, 0, columns, rows);

	ctx.save();
	ctx.imageSmoothingEnabled = false;
	// See-through screenshots would otherwise let the original show between the blocks.
	ctx.clearRect(x, y, width, height);
	ctx.drawImage(scratch, 0, 0, columns, rows, x, y, width, height);
	ctx.restore();
}

function drawSpotlights(ctx: Ctx, spotlights: BoxShape[], sheet: Sheet) {
	const { width, height } = sheet.picture;
	// One spotlight's dimming must not darken what another one lights up.
	const dim = new Path2D();
	const lit = new Path2D();
	for (const spot of spotlights) {
		// Other screenshots in the picture stay as they are.
		const { top, bottom } = screenshotAt(sheet, spot.y + spot.height / 2);
		dim.rect(0, top, width, bottom - top);
		const radius = Math.min(12, spot.width / 6, spot.height / 6);
		lit.roundRect(spot.x, spot.y, spot.width, spot.height, radius);
	}
	const layer = document.createElement("canvas");
	layer.width = width;
	layer.height = height;
	const layerCtx = layer.getContext("2d");
	if (!layerCtx) return;
	layerCtx.fillStyle = "rgba(0,0,0,0.6)";
	layerCtx.fill(dim);
	layerCtx.globalCompositeOperation = "destination-out";
	layerCtx.fillStyle = "#000";
	layerCtx.fill(lit, "nonzero");
	ctx.drawImage(layer, 0, 0);
}

function drawArrow(ctx: Ctx, shape: LineShape) {
	const { from, to, size } = shape;
	const length = Math.hypot(to.x - from.x, to.y - from.y);
	if (length < 1) return;
	const angle = Math.atan2(to.y - from.y, to.x - from.x);
	const head = Math.min(length, size * 4.2);
	const wing = head * 0.52;
	ctx.save();
	ctx.translate(to.x, to.y);
	ctx.rotate(angle);
	ctx.beginPath();
	ctx.moveTo(-length, 0);
	ctx.lineTo(-head * 0.8, 0);
	ctx.stroke();
	ctx.beginPath();
	ctx.moveTo(0, 0);
	ctx.lineTo(-head, -wing);
	ctx.lineTo(-head * 0.78, 0);
	ctx.lineTo(-head, wing);
	ctx.closePath();
	ctx.fill();
	ctx.restore();
}

function drawText(ctx: Ctx, shape: TextShape) {
	ctx.font = textFont(shape.size);
	ctx.textBaseline = "middle";
	ctx.lineJoin = "round";
	// A thin outline keeps the text readable over any part of a screenshot.
	ctx.strokeStyle = contrastColor(shape.color);
	ctx.lineWidth = Math.max(2, shape.size * 0.16);
	shape.text.split("\n").forEach((line, index) => {
		const y = shape.y + (index + 0.5) * shape.size * TEXT_LINE_HEIGHT;
		ctx.strokeText(line, shape.x, y);
		ctx.fillText(line, shape.x, y);
	});
}

function drawShape(ctx: Ctx, shape: Shape) {
	ctx.save();
	ctx.strokeStyle = shape.color;
	ctx.fillStyle = shape.color;
	ctx.lineWidth = shape.size;
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	if (isPath(shape)) {
		if (shape.type === "highlighter") {
			ctx.globalAlpha = 0.4;
			ctx.globalCompositeOperation = "multiply";
		}
		ctx.beginPath();
		const [first, ...rest] = shape.points;
		ctx.moveTo(first.x, first.y);
		if (rest.length === 0) ctx.lineTo(first.x + 0.01, first.y);
		for (const point of rest) ctx.lineTo(point.x, point.y);
		ctx.stroke();
	} else if (shape.type === "arrow") {
		drawArrow(ctx, shape);
	} else if (isLine(shape)) {
		ctx.beginPath();
		ctx.moveTo(shape.from.x, shape.from.y);
		ctx.lineTo(shape.to.x, shape.to.y);
		ctx.stroke();
	} else if (shape.type === "rect") {
		ctx.beginPath();
		ctx.roundRect(
			shape.x,
			shape.y,
			shape.width,
			shape.height,
			Math.min(shape.size, shape.width / 2, shape.height / 2),
		);
		ctx.stroke();
	} else if (shape.type === "ellipse") {
		ctx.beginPath();
		ctx.ellipse(
			shape.x + shape.width / 2,
			shape.y + shape.height / 2,
			shape.width / 2,
			shape.height / 2,
			0,
			0,
			Math.PI * 2,
		);
		ctx.stroke();
	} else if (shape.type === "text") {
		drawText(ctx, shape);
	} else if (shape.type === "step") {
		ctx.beginPath();
		ctx.arc(shape.x, shape.y, shape.size, 0, Math.PI * 2);
		ctx.fill();
		ctx.strokeStyle = "#ffffff";
		ctx.lineWidth = Math.max(1.5, shape.size * 0.12);
		ctx.stroke();
		ctx.fillStyle = contrastColor(shape.color);
		ctx.font = textFont(shape.size * (shape.number > 9 ? 0.95 : 1.2));
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.fillText(String(shape.number), shape.x, shape.y + shape.size * 0.06);
	}
	ctx.restore();
}

/** Draw the picture and its annotations at full size, ignoring the crop. */
export function drawDoc(ctx: Ctx, doc: AnnotationDoc) {
	const { sheet } = doc;
	if (!sheet) return;
	const image = sheet.picture;
	ctx.clearRect(0, 0, image.width, image.height);
	ctx.drawImage(image, 0, 0);
	// Hiding always acts on the screenshot itself, so arrows and text stay readable on top.
	for (const shape of doc.shapes) {
		if (shape.type === "blur") drawMosaic(ctx, sheet, shape);
	}
	for (const shape of doc.shapes) {
		if (shape.type !== "redact") continue;
		ctx.fillStyle = shape.color;
		ctx.fillRect(
			Math.floor(shape.x),
			Math.floor(shape.y),
			Math.ceil(shape.width) + 1,
			Math.ceil(shape.height) + 1,
		);
	}
	const spotlights = doc.shapes.filter(
		(shape): shape is BoxShape => isBox(shape) && shape.type === "spotlight",
	);
	if (spotlights.length > 0) drawSpotlights(ctx, spotlights, sheet);
	for (const shape of doc.shapes) drawShape(ctx, shape);
}

export const newSheet = (picture: Picture): Sheet => ({
	picture,
	starts: [0],
	shortSide: Math.min(picture.width, picture.height),
});

/** Much more than this, and a graphics card can't hold the picture any more. */
const MAX_HEIGHT = 16_000;

/** The same document with another screenshot directly below what is there, or null if it's too tall. */
export function addBelow(
	doc: AnnotationDoc,
	added: Picture,
	measure?: MeasureText,
): AnnotationDoc | null {
	const { sheet } = doc;
	if (!sheet) return null;
	const { picture, starts, shortSide } = sheet;
	const kept = doc.crop ?? { x: 0, y: 0, width: picture.width, height: picture.height };
	const joined = document.createElement("canvas");
	joined.width = Math.max(kept.width, added.width);
	joined.height = kept.height + added.height;
	if (joined.height > MAX_HEIGHT) return null;
	const ctx = joined.getContext("2d");
	if (!ctx) throw new Error(say("annotate.imageNotDrawn"));
	// Beside the narrower of the two. See-through would turn black in many programs.
	ctx.fillStyle = "#ffffff";
	if (kept.width < joined.width) {
		ctx.fillRect(kept.width, 0, joined.width - kept.width, kept.height);
	}
	if (added.width < joined.width) {
		ctx.fillRect(added.width, kept.height, joined.width - added.width, added.height);
	}
	const { x, y, width, height } = kept;
	ctx.drawImage(picture, x, y, width, height, 0, 0, width, height);
	ctx.drawImage(added, 0, height);
	return {
		sheet: {
			picture: joined,
			starts: [...cutStarts(starts, kept), height],
			shortSide: Math.max(shortSide, Math.min(added.width, added.height)),
		},
		shapes: cutShapes(doc.shapes, kept, (box) => blockSizeOf(box, sheet), measure),
		crop: null,
	};
}

export async function renderPng(doc: AnnotationDoc): Promise<ArrayBuffer> {
	const full = document.createElement("canvas");
	const ctx = full.getContext("2d");
	if (!ctx || !doc.sheet) throw new Error(say("annotate.imageNotDrawn"));
	full.width = doc.sheet.picture.width;
	full.height = doc.sheet.picture.height;
	drawDoc(ctx, doc);

	let output = full;
	if (doc.crop) {
		output = document.createElement("canvas");
		output.width = doc.crop.width;
		output.height = doc.crop.height;
		output.getContext("2d")?.drawImage(full, -doc.crop.x, -doc.crop.y);
	}
	const blob = await new Promise<Blob | null>((resolve) => output.toBlob(resolve, "image/png"));
	if (!blob) throw new Error(say("annotate.imageNotSaved"));
	return blob.arrayBuffer();
}
