import type { Rect } from "../types";

/** Everything here is in image pixels, so saving never depends on how the window was zoomed. */

export interface Point {
	x: number;
	y: number;
}

export type BoxKind = "rect" | "ellipse" | "blur" | "redact" | "spotlight";
export type LineKind = "arrow" | "line";
export type PathKind = "pen" | "highlighter";
export type Tool = "select" | "crop" | BoxKind | LineKind | PathKind | "text" | "step";

interface ShapeBase {
	id: string;
	color: string;
	/** Stroke width; for text the font size, and for steps the circle's radius. */
	size: number;
}
export interface BoxShape extends ShapeBase, Rect {
	type: BoxKind;
	/** A blur that was cut smaller stays at least as coarse as it was. */
	minBlock?: number;
}
export interface LineShape extends ShapeBase {
	type: LineKind;
	from: Point;
	to: Point;
}
export interface PathShape extends ShapeBase {
	type: PathKind;
	points: Point[];
}
export interface TextShape extends ShapeBase, Point {
	type: "text";
	text: string;
}
export interface StepShape extends ShapeBase, Point {
	type: "step";
	number: number;
}
export type Shape = BoxShape | LineShape | PathShape | TextShape | StepShape;

export type Picture = HTMLCanvasElement | ImageBitmap;

/** What is drawn on: one screenshot, or several below each other. */
export interface Sheet {
	picture: Picture;
	/** Where each screenshot in it begins, from top to bottom. */
	starts: number[];
	/** The short side of the largest screenshot, which decides how coarse a blur has to be. */
	shortSide: number;
}

export interface AnnotationDoc {
	/** Part of the document, so that adding a screenshot can be undone. */
	sheet: Sheet | null;
	shapes: Shape[];
	crop: Rect | null;
}

export const EMPTY_DOC: AnnotationDoc = { sheet: null, shapes: [], crop: null };
export const TEXT_LINE_HEIGHT = 1.25;

const BOX_KINDS: readonly string[] = ["rect", "ellipse", "blur", "redact", "spotlight"];

export const isBoxKind = (type: string): type is BoxKind => BOX_KINDS.includes(type);
export const isLineKind = (type: string): type is LineKind => type === "arrow" || type === "line";
export const isPathKind = (type: string): type is PathKind =>
	type === "pen" || type === "highlighter";
export const isBox = (shape: Shape): shape is BoxShape => isBoxKind(shape.type);
export const isLine = (shape: Shape): shape is LineShape => isLineKind(shape.type);
export const isPath = (shape: Shape): shape is PathShape => isPathKind(shape.type);

export function rectFrom(a: Point, b: Point): Rect {
	return {
		x: Math.min(a.x, b.x),
		y: Math.min(a.y, b.y),
		width: Math.abs(a.x - b.x),
		height: Math.abs(a.y - b.y),
	};
}

/** Holding Shift draws squares and circles, and snaps lines to 45 degrees. */
export function constrain(from: Point, to: Point, type: BoxKind | LineKind): Point {
	const dx = to.x - from.x;
	const dy = to.y - from.y;
	if (isLineKind(type)) {
		const step = Math.PI / 4;
		const angle = Math.round(Math.atan2(dy, dx) / step) * step;
		const length = Math.hypot(dx, dy);
		return { x: from.x + Math.cos(angle) * length, y: from.y + Math.sin(angle) * length };
	}
	const side = Math.max(Math.abs(dx), Math.abs(dy));
	return { x: from.x + (dx < 0 ? -side : side), y: from.y + (dy < 0 ? -side : side) };
}

export function clampToImage(rect: Rect, width: number, height: number): Rect {
	const x = Math.round(Math.max(0, Math.min(width, rect.x)));
	const y = Math.round(Math.max(0, Math.min(height, rect.y)));
	return {
		x,
		y,
		width: Math.round(Math.min(width, rect.x + rect.width)) - x,
		height: Math.round(Math.min(height, rect.y + rect.height)) - y,
	};
}

export type MeasureText = (line: string, fontSize: number) => number;
/** Good enough where no canvas is around. The editor passes a real measurement. */
const roughMeasure: MeasureText = (line, fontSize) => line.length * fontSize * 0.58;

export function boundsOf(shape: Shape, measure: MeasureText = roughMeasure): Rect {
	if (isBox(shape)) return { x: shape.x, y: shape.y, width: shape.width, height: shape.height };
	if (isLine(shape)) return rectFrom(shape.from, shape.to);
	if (isPath(shape)) {
		const xs = shape.points.map((point) => point.x);
		const ys = shape.points.map((point) => point.y);
		// Not Math.min(...xs): a long pen stroke can have more points than a call can take.
		const min = (values: number[]) => values.reduce((a, b) => Math.min(a, b), Infinity);
		const max = (values: number[]) => values.reduce((a, b) => Math.max(a, b), -Infinity);
		return rectFrom({ x: min(xs), y: min(ys) }, { x: max(xs), y: max(ys) });
	}
	if (shape.type === "text") {
		const lines = shape.text.split("\n");
		return {
			x: shape.x,
			y: shape.y,
			width: Math.max(...lines.map((line) => measure(line, shape.size))),
			height: lines.length * shape.size * TEXT_LINE_HEIGHT,
		};
	}
	return {
		x: shape.x - shape.size,
		y: shape.y - shape.size,
		width: shape.size * 2,
		height: shape.size * 2,
	};
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const lengthSquared = dx * dx + dy * dy;
	const t = lengthSquared
		? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared))
		: 0;
	return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

const contains = (rect: Rect, p: Point, pad = 0) =>
	p.x >= rect.x - pad &&
	p.y >= rect.y - pad &&
	p.x <= rect.x + rect.width + pad &&
	p.y <= rect.y + rect.height + pad;

function hits(shape: Shape, p: Point, slop: number, measure?: MeasureText): boolean {
	if (isLine(shape)) {
		return distanceToSegment(p, shape.from, shape.to) <= shape.size / 2 + slop;
	}
	if (isPath(shape)) {
		const reach = shape.size / 2 + slop;
		return shape.points.some(
			(point, index) => distanceToSegment(p, shape.points[Math.max(0, index - 1)], point) <= reach,
		);
	}
	const bounds = boundsOf(shape, measure);
	if (shape.type === "rect" || shape.type === "ellipse" || shape.type === "spotlight") {
		// Outlines are hollow: a click in the middle should reach whatever is inside.
		const edge = Math.max(shape.type === "spotlight" ? 0 : shape.size, 0) / 2 + slop;
		const inner = {
			x: bounds.x + edge,
			y: bounds.y + edge,
			width: bounds.width - edge * 2,
			height: bounds.height - edge * 2,
		};
		const insideHole = inner.width > 0 && inner.height > 0 && contains(inner, p);
		return contains(bounds, p, edge) && !insideHole;
	}
	return contains(bounds, p, slop);
}

/** The topmost shape under the pointer. */
export function shapeAt(
	shapes: Shape[],
	p: Point,
	slop: number,
	measure?: MeasureText,
): Shape | null {
	for (let i = shapes.length - 1; i >= 0; i--) {
		if (hits(shapes[i], p, slop, measure)) return shapes[i];
	}
	return null;
}

export function moveShape(shape: Shape, dx: number, dy: number): Shape {
	const shift = (p: Point) => ({ x: p.x + dx, y: p.y + dy });
	if (isLine(shape)) return { ...shape, from: shift(shape.from), to: shift(shape.to) };
	if (isPath(shape)) return { ...shape, points: shape.points.map(shift) };
	return { ...shape, ...shift(shape) };
}

const overlap = (a: Rect, b: Rect): Rect | null => {
	const x = Math.max(a.x, b.x);
	const y = Math.max(a.y, b.y);
	const width = Math.min(a.x + a.width, b.x + b.width) - x;
	const height = Math.min(a.y + a.height, b.y + b.height) - y;
	return width > 0 && height > 0 ? { x, y, width, height } : null;
};

/** What is left of the shapes when everything outside `area` goes, seen from its corner. */
export function cutShapes(
	shapes: Shape[],
	area: Rect,
	blockSize: (box: BoxShape) => number,
	measure?: MeasureText,
): Shape[] {
	return shapes.flatMap((shape) => {
		if (isBox(shape) && shape.type !== "rect" && shape.type !== "ellipse") {
			const rest = overlap(shape, area);
			if (!rest) return [];
			const minBlock = shape.type === "blur" ? { minBlock: blockSize(shape) } : {};
			return [moveShape({ ...shape, ...rest, ...minBlock }, -area.x, -area.y)];
		}
		const { x, y, width, height } = boundsOf(shape, measure);
		// Room for the line itself, or a level line would have no height at all.
		const edge = shape.type === "text" || shape.type === "step" ? 0 : shape.size / 2;
		const bounds = { x: x - edge, y: y - edge, width: width + edge * 2, height: height + edge * 2 };
		return overlap(bounds, area) ? [moveShape(shape, -area.x, -area.y)] : [];
	});
}

/** Where the screenshots in a sheet begin once only `area` of it is left. */
export const cutStarts = (starts: number[], area: Rect) => [
	0,
	...starts.map((start) => start - area.y).filter((start) => start > 0 && start < area.height),
];

/** From the top of the screenshot that a point is in, down to the next one. */
export function screenshotAt(sheet: Sheet, y: number): { top: number; bottom: number } {
	const top = sheet.starts.filter((start) => start <= y).at(-1) ?? 0;
	const bottom = sheet.starts.find((start) => start > top) ?? sheet.picture.height;
	return { top, bottom };
}

export type Handle = "nw" | "ne" | "sw" | "se" | "from" | "to";

export function handlesOf(shape: Shape): Array<{ handle: Handle; at: Point }> {
	if (isLine(shape)) {
		return [
			{ handle: "from", at: shape.from },
			{ handle: "to", at: shape.to },
		];
	}
	return isBox(shape) ? rectHandles(shape) : [];
}

export function rectHandles(rect: Rect): Array<{ handle: Handle; at: Point }> {
	const right = rect.x + rect.width;
	const bottom = rect.y + rect.height;
	return [
		{ handle: "nw", at: { x: rect.x, y: rect.y } },
		{ handle: "ne", at: { x: right, y: rect.y } },
		{ handle: "sw", at: { x: rect.x, y: bottom } },
		{ handle: "se", at: { x: right, y: bottom } },
	];
}

/** Drag a corner to a new point; dragging past the opposite corner flips the box. */
export function resizeRect(rect: Rect, handle: Handle, to: Point): Rect {
	const opposite = {
		x: handle === "nw" || handle === "sw" ? rect.x + rect.width : rect.x,
		y: handle === "nw" || handle === "ne" ? rect.y + rect.height : rect.y,
	};
	return rectFrom(opposite, to);
}

export function resizeShape(shape: Shape, handle: Handle, to: Point): Shape {
	if (isLine(shape)) {
		return handle === "from" ? { ...shape, from: to } : { ...shape, to };
	}
	return isBox(shape) ? { ...shape, ...resizeRect(shape, handle, to) } : shape;
}

/** Numbered steps count up from the highest one on the image. */
export function nextStepNumber(shapes: Shape[]): number {
	return (
		shapes.reduce(
			(highest, shape) => (shape.type === "step" ? Math.max(highest, shape.number) : highest),
			0,
		) + 1
	);
}

/** Remove a shape, closing the gap when it was a numbered step. */
export function removeShape(shapes: Shape[], id: string): Shape[] {
	const removed = shapes.find((shape) => shape.id === id);
	const rest = shapes.filter((shape) => shape.id !== id);
	if (removed?.type !== "step") return rest;
	if (rest.some((shape) => shape.type === "step" && shape.number === removed.number)) return rest;
	return rest.map((shape) =>
		shape.type === "step" && shape.number > removed.number
			? { ...shape, number: shape.number - 1 }
			: shape,
	);
}

// ---------------------------------------------------------------- undo

export interface History {
	past: AnnotationDoc[];
	present: AnnotationDoc;
	future: AnnotationDoc[];
}

export const newHistory = (present: AnnotationDoc = EMPTY_DOC): History => ({
	past: [],
	present,
	future: [],
});

const MAX_UNDO = 200;

export function commit(history: History, next: AnnotationDoc): History {
	if (next === history.present) return history;
	return {
		past: [...history.past, history.present].slice(-MAX_UNDO),
		present: next,
		future: [],
	};
}

export function undo(history: History): History {
	const previous = history.past.at(-1);
	if (!previous) return history;
	return {
		past: history.past.slice(0, -1),
		present: previous,
		future: [history.present, ...history.future],
	};
}

export function redo(history: History): History {
	const [next, ...future] = history.future;
	if (!next) return history;
	return { past: [...history.past, history.present], present: next, future };
}
