import {
	ArrowUpRight,
	Check,
	Circle,
	CloudUpload,
	Copy,
	Crop,
	Focus,
	Grid3x3,
	Hash,
	Highlighter,
	type LucideIcon,
	Minus,
	MousePointer2,
	Pencil,
	Plus,
	RectangleHorizontal,
	Redo2,
	Save,
	Square,
	Trash2,
	Type,
	Undo2,
} from "lucide-react";
import {
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { useScopedT } from "@/contexts/I18nContext";
import { useDriveIsOn } from "../DriveButtons";
import { sayOpen } from "../sayOpen";
import type { ActionResult, Rect } from "../types";
import {
	type AnnotationDoc,
	boundsOf,
	clampToImage,
	commit,
	constrain,
	EMPTY_DOC,
	type Handle,
	handlesOf,
	isBoxKind,
	isLineKind,
	isPathKind,
	type MeasureText,
	moveShape,
	newHistory,
	nextStepNumber,
	type Point,
	rectFrom,
	rectHandles,
	redo,
	removeShape,
	resizeRect,
	resizeShape,
	type Shape,
	shapeAt,
	TEXT_LINE_HEIGHT,
	type Tool,
	undo,
} from "./model";
import { addBelow, contrastColor, drawDoc, newSheet, renderPng, textFont } from "./render";

const TOOLS: Array<{ tool: Tool; key: string; icon: LucideIcon }> = [
	{ tool: "select", key: "V", icon: MousePointer2 },
	{ tool: "crop", key: "C", icon: Crop },
	{ tool: "arrow", key: "A", icon: ArrowUpRight },
	{ tool: "line", key: "L", icon: Minus },
	{ tool: "rect", key: "R", icon: Square },
	{ tool: "ellipse", key: "O", icon: Circle },
	{ tool: "pen", key: "P", icon: Pencil },
	{ tool: "highlighter", key: "H", icon: Highlighter },
	{ tool: "text", key: "T", icon: Type },
	{ tool: "step", key: "N", icon: Hash },
	{ tool: "spotlight", key: "S", icon: Focus },
	{ tool: "blur", key: "B", icon: Grid3x3 },
	{ tool: "redact", key: "X", icon: RectangleHorizontal },
];

const COLORS = [
	"#ef4444",
	"#f97316",
	"#facc15",
	"#22c55e",
	"#3b82f6",
	"#a855f7",
	"#ffffff",
	"#111318",
];
const SIZES = [
	{ name: "small", factor: 0.65 },
	{ name: "medium", factor: 1 },
	{ name: "large", factor: 1.7 },
];
const STAGE_PADDING = 28;

type Drag =
	| { kind: "draw"; start: Point }
	| { kind: "move"; start: Point; original: Shape }
	| { kind: "resize"; handle: Handle; original: Shape }
	| { kind: "crop-new"; start: Point }
	| { kind: "crop-move"; start: Point; original: Rect }
	| { kind: "crop-resize"; handle: Handle; original: Rect };

interface TextDraft {
	id: string | null;
	at: Point;
	text: string;
	color: string;
	size: number;
}

let measureCtx: CanvasRenderingContext2D | null = null;
const measureText: MeasureText = (line, fontSize) => {
	measureCtx ??= document.createElement("canvas").getContext("2d");
	if (!measureCtx) return line.length * fontSize * 0.58;
	measureCtx.font = textFont(fontSize);
	return measureCtx.measureText(line).width;
};

export default function Annotator() {
	const t = useScopedT("clipkeep");
	const tc = useScopedT("common");
	const canUpload = useDriveIsOn();
	const [failed, setFailed] = useState(false);
	const [history, setHistory] = useState(newHistory);
	const [savedDoc, setSavedDoc] = useState<AnnotationDoc>(history.present);
	const [tool, setTool] = useState<Tool>("arrow");
	const [color, setColor] = useState(COLORS[0]);
	const [sizeIndex, setSizeIndex] = useState(1);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	/** The shape being drawn or dragged, shown but not yet in the undo history. */
	const [draft, setDraft] = useState<Shape | null>(null);
	const [cropDraft, setCropDraft] = useState<Rect | null>(null);
	const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
	const [stage, setStage] = useState({ width: 0, height: 0 });
	const [busy, setBusy] = useState(false);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const stageRef = useRef<HTMLDivElement>(null);
	const dragRef = useRef<Drag | null>(null);

	const doc = history.present;
	const image = doc.sheet?.picture ?? null;

	useEffect(() => {
		void (async () => {
			try {
				const init = await window.clipkeep.annotateInit();
				if (!init) throw new Error("No image");
				const picture = await createImageBitmap(new Blob([init.data]));
				const opened = { ...EMPTY_DOC, sheet: newSheet(picture) };
				setHistory(newHistory(opened));
				setSavedDoc(opened);
				sayOpen(`a picture of ${picture.width}x${picture.height}`);
			} catch (error) {
				console.error("Opening the screenshot failed:", error);
				setFailed(true);
			}
		})();
	}, []);

	useLayoutEffect(() => {
		const element = stageRef.current;
		if (!element) return;
		const observer = new ResizeObserver(() =>
			setStage({ width: element.clientWidth, height: element.clientHeight }),
		);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	// Another picture, because one was added or that was undone. What was chosen on the old one is gone.
	// biome-ignore lint/correctness/useExhaustiveDependencies: only when the picture changes
	useEffect(() => {
		setTool((current) => (current === "crop" ? "select" : current));
		setSelectedId(null);
	}, [image]);

	// While cropping, the whole picture is shown so a crop can also be made bigger again.
	const view = useMemo<Rect>(() => {
		if (!image) return { x: 0, y: 0, width: 1, height: 1 };
		if (tool !== "crop" && doc.crop) return doc.crop;
		return { x: 0, y: 0, width: image.width, height: image.height };
	}, [image, tool, doc.crop]);
	const fullSize = 1 / window.devicePixelRatio;
	const scale = Math.max(
		0.02,
		Math.min(
			fullSize,
			(stage.width - STAGE_PADDING * 2) / view.width,
			// Several screenshots below each other are scrolled, not shrunk until nothing can be read.
			Math.max(fullSize / 2, (stage.height - STAGE_PADDING * 2) / view.height),
		),
	);

	const unit = doc.sheet ? Math.max(0.8, Math.min(3, doc.sheet.shortSide / 700)) : 1;
	const sizeFor = useCallback(
		(type: Shape["type"], index = sizeIndex) => {
			const base = type === "text" ? 26 : type === "step" ? 20 : type === "highlighter" ? 22 : 5;
			return base * SIZES[index].factor * unit;
		},
		[sizeIndex, unit],
	);

	const shown = useMemo<AnnotationDoc>(() => {
		const editing = textDraft?.id;
		const shapes = doc.shapes
			.filter((shape) => shape.id !== editing)
			.map((shape) => (draft?.id === shape.id ? draft : shape));
		if (draft && !doc.shapes.some((shape) => shape.id === draft.id)) shapes.push(draft);
		return { ...doc, shapes };
	}, [doc, draft, textDraft?.id]);

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas || !image) return;
		if (canvas.width !== image.width || canvas.height !== image.height) {
			canvas.width = image.width;
			canvas.height = image.height;
		}
		const frame = requestAnimationFrame(() => {
			const ctx = canvas.getContext("2d");
			if (ctx) drawDoc(ctx, shown);
		});
		return () => cancelAnimationFrame(frame);
	}, [image, shown]);

	const change = useCallback((next: (current: AnnotationDoc) => AnnotationDoc) => {
		setHistory((current) => commit(current, next(current.present)));
	}, []);

	const putShape = useCallback(
		(shape: Shape) =>
			change((current) => ({
				...current,
				shapes: current.shapes.some((other) => other.id === shape.id)
					? current.shapes.map((other) => (other.id === shape.id ? shape : other))
					: [...current.shapes, shape],
			})),
		[change],
	);

	/** The document including any text still being typed. */
	const withTextDraft = useCallback(
		(current: AnnotationDoc): AnnotationDoc => {
			if (!textDraft) return current;
			const text = textDraft.text.trimEnd();
			const original = current.shapes.find((shape) => shape.id === textDraft.id);
			if (!text.trim()) {
				return original
					? { ...current, shapes: removeShape(current.shapes, original.id) }
					: current;
			}
			if (original?.type === "text") {
				const { color, size } = textDraft;
				if (original.text === text && original.color === color && original.size === size) {
					return current;
				}
				return {
					...current,
					shapes: current.shapes.map((shape) =>
						shape.id === original.id ? { ...original, text, color, size } : shape,
					),
				};
			}
			const shape: Shape = {
				id: crypto.randomUUID(),
				type: "text",
				...textDraft.at,
				text,
				color: textDraft.color,
				size: textDraft.size,
			};
			return { ...current, shapes: [...current.shapes, shape] };
		},
		[textDraft],
	);

	const finishText = useCallback(() => {
		if (!textDraft) return;
		setHistory((current) => commit(current, withTextDraft(current.present)));
		setTextDraft(null);
	}, [textDraft, withTextDraft]);

	/** The document cut down to the crop on screen. */
	const withCropDraft = useCallback(
		(current: AnnotationDoc): AnnotationDoc => {
			if (!image) return current;
			const crop = cropDraft && clampToImage(cropDraft, image.width, image.height);
			const isWhole = crop && crop.width >= image.width && crop.height >= image.height;
			const next = !crop || isWhole ? null : crop;
			if (JSON.stringify(next) === JSON.stringify(current.crop)) return current;
			return { ...current, crop: next };
		},
		[cropDraft, image],
	);

	const dirty =
		doc !== savedDoc ||
		Boolean(textDraft?.text.trim()) ||
		(tool === "crop" && withCropDraft(doc) !== doc);
	useEffect(() => window.clipkeep.setAnnotateDirty(dirty), [dirty]);

	const applyCrop = useCallback(() => {
		change(withCropDraft);
		setTool("select");
	}, [change, withCropDraft]);

	const chooseTool = useCallback(
		(next: Tool) => {
			finishText();
			setTool(next);
			setSelectedId(null);
			setDraft(null);
			if (next === "crop" && image) {
				setCropDraft(doc.crop ?? { x: 0, y: 0, width: image.width, height: image.height });
			}
		},
		[doc.crop, finishText, image],
	);

	const selected = shown.shapes.find((shape) => shape.id === selectedId) ?? null;

	const deleteSelected = useCallback(() => {
		if (!selectedId) return;
		change((current) => ({ ...current, shapes: removeShape(current.shapes, selectedId) }));
		setSelectedId(null);
	}, [change, selectedId]);

	/**
	 * What is on screen is what counts: text still being typed is included, and everything outside
	 * a crop that wasn't applied yet is left out.
	 */
	const asShown = useCallback(() => {
		const typed = withTextDraft(doc);
		return tool === "crop" ? withCropDraft(typed) : typed;
	}, [doc, tool, withCropDraft, withTextDraft]);

	const run = useCallback(
		async (
			work: (png: ArrayBuffer) => Promise<ActionResult>,
			done: string | (() => string),
			marksSaved: boolean,
		) => {
			if (!image || busy) return;
			setBusy(true);
			try {
				const finalDoc = asShown();
				setHistory((current) => commit(current, finalDoc));
				setTextDraft(null);
				if (tool === "crop") setTool("select");
				const result = await work(await renderPng(finalDoc));
				if (!result.success) {
					toast.error(result.error ?? t("annotate.failed"));
					return;
				}
				// Anything changed while it was being saved is still unsaved.
				if (marksSaved) setSavedDoc(finalDoc);
				if (result.warning) toast.warning(result.warning, { duration: 15_000 });
				const text = typeof done === "string" ? done : done();
				toast.success(t(result.copied ? `${text}Copied` : text));
			} catch (error) {
				toast.error(error instanceof Error ? error.message : t("annotate.failed"));
			} finally {
				setBusy(false);
			}
		},
		[image, busy, asShown, tool, t],
	);

	const addScreenshot = useCallback(async () => {
		if (!image || busy) return;
		setBusy(true);
		try {
			const { data, error } = await window.clipkeep.addScreenshot();
			if (error) toast.error(error);
			if (!data) return;
			const before = asShown();
			const after = addBelow(before, await createImageBitmap(new Blob([data])), measureText);
			if (!after) {
				toast.error(t("annotate.tooTall"));
				return;
			}
			setHistory((current) => commit(commit(current, before), after));
			setTextDraft(null);
			console.info(`Added a screenshot, the picture is now ${after.sheet?.picture.height} high`);
			// Once it is drawn, show the one that was just added.
			setTimeout(() => stageRef.current?.scrollTo({ top: stageRef.current.scrollHeight }), 50);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : t("annotate.failed"));
		} finally {
			setBusy(false);
		}
	}, [image, busy, asShown, t]);

	const save = useCallback(
		() => run((png) => window.clipkeep.saveImage(png, false), "annotate.saved", true),
		[run],
	);
	const saveAndUpload = () => {
		let isSent = false;
		return run(
			async (png) => {
				const saved = await window.clipkeep.saveImage(png, false);
				if (!saved.success || !saved.path) return saved;
				const sent = await window.clipkeep.uploadStep(saved.path, "upload");
				isSent = sent.success;
				// It is saved either way, so this is no reason to say that it isn't.
				return {
					...saved,
					copied: false,
					warning: [saved.warning, sent.error].filter(Boolean).join(" "),
				};
			},
			() => (isSent ? "drive.savedUploading" : "annotate.saved"),
			true,
		);
	};
	const saveCopy = () =>
		run((png) => window.clipkeep.saveImage(png, true), "annotate.savedAsCopy", true);
	const copy = useCallback(
		() => run((png) => window.clipkeep.copyImage(png), "library.copied", false),
		[run],
	);

	/** Text being typed is finished first, or it would come back as a second copy. */
	const step = useCallback(
		(direction: typeof undo) => {
			finishText();
			setHistory(direction);
		},
		[finishText],
	);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			const key = event.key.toLowerCase();
			const isCommand = event.ctrlKey || event.metaKey;
			// While typing, every other key belongs to the text.
			if (event.target instanceof HTMLTextAreaElement && !(isCommand && key === "s")) return;
			if (isCommand) {
				if (key === "z") step(event.shiftKey ? redo : undo);
				else if (key === "y") step(redo);
				else if (key === "s") void save();
				else if (key === "c") void copy();
				else return;
				event.preventDefault();
				setDraft(null);
				return;
			}
			if (event.key === "Delete" || event.key === "Backspace") deleteSelected();
			else if (event.key === "Enter" && tool === "crop") applyCrop();
			else if (event.key === "Escape") {
				if (tool === "crop") chooseTool("select");
				setSelectedId(null);
			} else {
				const match = TOOLS.find((entry) => entry.key.toLowerCase() === key);
				if (match && !event.altKey) chooseTool(match.tool);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [applyCrop, chooseTool, copy, deleteSelected, save, step, tool]);

	const toImage = (event: { clientX: number; clientY: number }): Point => {
		const box = canvasRef.current?.getBoundingClientRect();
		if (!box || !image) return { x: 0, y: 0 };
		return {
			x: Math.max(0, Math.min(image.width, (event.clientX - box.left) / scale)),
			y: Math.max(0, Math.min(image.height, (event.clientY - box.top) / scale)),
		};
	};
	const slop = 7 / scale;
	const handleAt = (handles: Array<{ handle: Handle; at: Point }>, p: Point) =>
		handles.find(({ at }) => Math.hypot(at.x - p.x, at.y - p.y) <= slop * 1.3)?.handle;

	const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (event.button !== 0 || !image) return;
		if (textDraft) {
			// The first click outside only finishes the text.
			finishText();
			return;
		}
		event.currentTarget.setPointerCapture(event.pointerId);
		const p = toImage(event);

		if (tool === "crop") {
			const current = cropDraft ?? view;
			const handle = handleAt(rectHandles(current), p);
			const isWhole = current.width >= image.width && current.height >= image.height;
			const inside =
				p.x > current.x &&
				p.y > current.y &&
				p.x < current.x + current.width &&
				p.y < current.y + current.height;
			if (handle) dragRef.current = { kind: "crop-resize", handle, original: current };
			else if (inside && !isWhole)
				dragRef.current = { kind: "crop-move", start: p, original: current };
			else dragRef.current = { kind: "crop-new", start: p };
			return;
		}

		if (tool === "select") {
			const handle = selected && handleAt(handlesOf(selected), p);
			if (selected && handle) {
				dragRef.current = { kind: "resize", handle, original: selected };
				return;
			}
			// Shapes outside the crop can't be seen, so a click out there isn't meant for them.
			const isOnPicture =
				p.x >= view.x - slop &&
				p.y >= view.y - slop &&
				p.x <= view.x + view.width + slop &&
				p.y <= view.y + view.height + slop;
			const hit = isOnPicture ? shapeAt(doc.shapes, p, slop, measureText) : undefined;
			setSelectedId(hit?.id ?? null);
			if (hit) dragRef.current = { kind: "move", start: p, original: hit };
			return;
		}

		const base = { id: crypto.randomUUID(), color, size: sizeFor(tool) };
		if (tool === "text") {
			event.preventDefault();
			setTextDraft({
				id: null,
				at: { x: p.x, y: p.y - (base.size * TEXT_LINE_HEIGHT) / 2 },
				text: "",
				color,
				size: base.size,
			});
			return;
		}
		if (tool === "step") {
			putShape({ ...base, type: "step", ...p, number: nextStepNumber(doc.shapes) });
			return;
		}
		dragRef.current = { kind: "draw", start: p };
		if (isPathKind(tool)) setDraft({ ...base, type: tool, points: [p] });
		else if (isLineKind(tool)) setDraft({ ...base, type: tool, from: p, to: p });
		else if (isBoxKind(tool)) {
			const boxColor = tool === "redact" ? "#111318" : color;
			setDraft({ ...base, color: boxColor, type: tool, ...p, width: 0, height: 0 });
		}
	};

	const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
		const drag = dragRef.current;
		if (!drag || !image) return;
		const p = toImage(event);
		const shift = event.shiftKey;
		switch (drag.kind) {
			case "draw":
				setDraft((current) => {
					if (!current) return current;
					if (current.type === "pen" || current.type === "highlighter") {
						return { ...current, points: [...current.points, p] };
					}
					if (current.type === "arrow" || current.type === "line") {
						return { ...current, to: shift ? constrain(drag.start, p, current.type) : p };
					}
					if (isBoxKind(current.type)) {
						const end = shift ? constrain(drag.start, p, current.type) : p;
						return { ...current, ...rectFrom(drag.start, end) } as Shape;
					}
					return current;
				});
				break;
			case "move":
				setDraft(moveShape(drag.original, p.x - drag.start.x, p.y - drag.start.y));
				break;
			case "resize":
				setDraft(resizeShape(drag.original, drag.handle, p));
				break;
			case "crop-new":
				setCropDraft(rectFrom(drag.start, p));
				break;
			case "crop-resize":
				setCropDraft(resizeRect(drag.original, drag.handle, p));
				break;
			case "crop-move": {
				const { original, start } = drag;
				setCropDraft({
					...original,
					x: Math.max(0, Math.min(image.width - original.width, original.x + p.x - start.x)),
					y: Math.max(0, Math.min(image.height - original.height, original.y + p.y - start.y)),
				});
				break;
			}
		}
	};

	const onPointerUp = () => {
		const drag = dragRef.current;
		dragRef.current = null;
		if (!drag || !image) return;
		if (drag.kind.startsWith("crop")) {
			// A stray click shouldn't leave a crop too small to grab.
			if (!cropDraft || cropDraft.width < 8 || cropDraft.height < 8) {
				setCropDraft(doc.crop ?? { x: 0, y: 0, width: image.width, height: image.height });
			}
			return;
		}
		if (!draft) return;
		const bounds = boundsOf(draft, measureText);
		const tooSmall =
			drag.kind === "draw" &&
			!isPathKind(draft.type) &&
			Math.max(bounds.width, bounds.height) < 4 / scale;
		if (!tooSmall) {
			putShape(draft);
			if (drag.kind === "draw" && isBoxKind(draft.type)) setSelectedId(draft.id);
		}
		setDraft(null);
	};

	const restyle = (patch: { color?: string; sizeIndex?: number }) => {
		if (patch.color) setColor(patch.color);
		if (patch.sizeIndex !== undefined) setSizeIndex(patch.sizeIndex);
		if (textDraft) {
			setTextDraft({
				...textDraft,
				color: patch.color ?? textDraft.color,
				size: patch.sizeIndex === undefined ? textDraft.size : sizeFor("text", patch.sizeIndex),
			});
			return;
		}
		if (tool !== "select" || !selected) return;
		putShape({
			...selected,
			color: patch.color ?? selected.color,
			size: patch.sizeIndex === undefined ? selected.size : sizeFor(selected.type, patch.sizeIndex),
		});
	};

	const iconButton = (active: boolean) =>
		`flex h-9 w-8 items-center justify-center rounded-lg transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#34B27B] disabled:opacity-35 ${
			active ? "bg-[#34B27B] text-[#06150e]" : "text-white/80 hover:bg-white/10 hover:text-white"
		}`;
	const textButton =
		"flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#34B27B] disabled:opacity-50";

	const outline = tool === "crop" ? cropDraft : selected && boundsOf(selected, measureText);
	const handles =
		tool === "crop" && cropDraft ? rectHandles(cropDraft) : selected ? handlesOf(selected) : [];

	return (
		<div className="flex h-screen flex-col bg-[#111318] text-white">
			<header className="flex flex-wrap items-center gap-1 border-b border-white/10 px-3 py-2">
				{TOOLS.map(({ tool: id, key, icon: Icon }) => (
					<button
						key={id}
						type="button"
						title={`${t(`annotate.${id}`)} (${key})`}
						aria-label={t(`annotate.${id}`)}
						aria-pressed={tool === id}
						data-testid={`tool-${id}`}
						className={iconButton(tool === id)}
						onClick={() => chooseTool(id)}
					>
						<Icon size={18} fill={id === "redact" ? "currentColor" : "none"} />
					</button>
				))}
				<div className="mx-1.5 h-6 w-px bg-white/15" />
				{COLORS.map((value) => (
					<button
						key={value}
						type="button"
						aria-label={`${t("annotate.colour")} ${value}`}
						aria-pressed={color === value}
						className={`h-5 w-5 rounded-full border border-white/40 ${
							color === value ? "ring-2 ring-white ring-offset-2 ring-offset-[#111318]" : ""
						}`}
						style={{ backgroundColor: value }}
						onClick={() => restyle({ color: value })}
					/>
				))}
				<div className="mx-1.5 h-6 w-px bg-white/15" />
				{SIZES.map(({ name }, index) => (
					<button
						key={name}
						type="button"
						title={t(`annotate.${name}`)}
						aria-label={t(`annotate.${name}`)}
						aria-pressed={sizeIndex === index}
						className={`flex h-9 w-7 items-center justify-center rounded-lg ${
							sizeIndex === index ? "bg-white/15" : "hover:bg-white/10"
						}`}
						onClick={() => restyle({ sizeIndex: index })}
					>
						<span
							className="rounded-full bg-white"
							style={{ width: 5 + index * 4, height: 5 + index * 4 }}
						/>
					</button>
				))}
				<div className="mx-1.5 h-6 w-px bg-white/15" />
				<button
					type="button"
					aria-label={tc("actions.undo")}
					title={tc("actions.undo")}
					className={iconButton(false)}
					disabled={history.past.length === 0}
					onClick={() => step(undo)}
				>
					<Undo2 size={18} />
				</button>
				<button
					type="button"
					aria-label={tc("actions.redo")}
					title={tc("actions.redo")}
					className={iconButton(false)}
					disabled={history.future.length === 0}
					onClick={() => step(redo)}
				>
					<Redo2 size={18} />
				</button>
				<button
					type="button"
					aria-label={t("annotate.deleteSelected")}
					title={t("annotate.deleteSelected")}
					className={iconButton(false)}
					disabled={!selected}
					onClick={deleteSelected}
				>
					<Trash2 size={18} />
				</button>
				<div className="mx-1.5 h-6 w-px bg-white/15" />
				<button
					type="button"
					aria-label={t("annotate.add")}
					title={t("annotate.add")}
					data-testid="annotate-add"
					className={iconButton(false)}
					disabled={!image || busy}
					onClick={() => void addScreenshot()}
				>
					<Plus size={20} />
				</button>

				<div className="ml-auto flex items-center gap-2">
					{tool === "crop" ? (
						<button
							type="button"
							data-testid="apply-crop"
							className={`${textButton} bg-[#34B27B] text-[#06150e] hover:bg-[#45c98e]`}
							onClick={applyCrop}
						>
							<Check size={16} /> {t("annotate.applyCrop")}
						</button>
					) : (
						<>
							<button
								type="button"
								data-testid="annotate-copy"
								className={`${textButton} bg-white/10 hover:bg-white/20`}
								disabled={!image || busy}
								onClick={() => void copy()}
							>
								<Copy size={16} /> {tc("actions.copy")}
							</button>
							<button
								type="button"
								data-testid="annotate-save-copy"
								className={`${textButton} bg-white/10 hover:bg-white/20`}
								disabled={!image || busy}
								onClick={() => void saveCopy()}
							>
								{t("annotate.saveAsCopy")}
							</button>
							<button
								type="button"
								data-testid="annotate-save"
								title={t("annotate.saveHint")}
								className={`${textButton} bg-[#34B27B] text-[#06150e] hover:bg-[#45c98e]`}
								disabled={!image || busy}
								onClick={() => void save()}
							>
								<Save size={16} /> {tc("actions.save")}
							</button>
							{canUpload && (
								<button
									type="button"
									data-testid="annotate-upload"
									className={`${textButton} bg-white/10 hover:bg-white/20`}
									disabled={!image || busy}
									onClick={() => void saveAndUpload()}
								>
									<CloudUpload size={16} /> {t("drive.saveAndUpload")}
								</button>
							)}
						</>
					)}
				</div>
			</header>

			<div
				ref={stageRef}
				data-testid="annotate-stage"
				className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto bg-[#0a0b0e] [color-scheme:dark]"
				// Always the same room for the scroll bar, or it could keep coming and going.
				style={{ scrollbarGutter: "stable both-edges" }}
			>
				<div
					className="relative min-h-full touch-none select-none overflow-hidden"
					style={{
						height: view.height * scale + STAGE_PADDING * 2,
						cursor: tool === "select" ? "default" : tool === "text" ? "text" : "crosshair",
					}}
					onPointerDown={onPointerDown}
					onPointerMove={onPointerMove}
					onPointerUp={onPointerUp}
					onPointerCancel={onPointerUp}
					onDoubleClick={(event) => {
						if (tool !== "select") return;
						const hit = shapeAt(doc.shapes, toImage(event), slop, measureText);
						if (hit?.type !== "text") return;
						setSelectedId(null);
						setTextDraft({
							id: hit.id,
							at: { x: hit.x, y: hit.y },
							text: hit.text,
							color: hit.color,
							size: hit.size,
						});
					}}
				>
					{failed && (
						<p className="absolute inset-0 flex items-center justify-center text-sm text-white/70">
							{t("annotate.notOpened")}
						</p>
					)}
					<div
						className="absolute overflow-hidden"
						style={{
							width: view.width * scale,
							height: view.height * scale,
							left: (stage.width - view.width * scale) / 2,
							top: Math.max(STAGE_PADDING, (stage.height - view.height * scale) / 2),
							visibility: image && stage.width > 0 ? "visible" : "hidden",
						}}
					>
						<canvas
							ref={canvasRef}
							data-testid="annotate-canvas"
							className="absolute max-w-none"
							style={{
								left: -view.x * scale,
								top: -view.y * scale,
								width: (image?.width ?? 0) * scale,
								height: (image?.height ?? 0) * scale,
							}}
						/>
						{outline && (
							<div
								className="pointer-events-none absolute border border-dashed border-white"
								style={{
									left: (outline.x - view.x) * scale,
									top: (outline.y - view.y) * scale,
									width: outline.width * scale,
									height: outline.height * scale,
									boxShadow:
										tool === "crop" ? "0 0 0 100vmax rgba(0,0,0,0.6)" : "0 0 0 1px rgba(0,0,0,0.5)",
								}}
							/>
						)}
						{handles.map(({ handle, at }) => (
							<div
								key={handle}
								className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-sm border border-black/60 bg-white"
								style={{ left: (at.x - view.x) * scale, top: (at.y - view.y) * scale }}
							/>
						))}
						{textDraft && (
							<textarea
								autoFocus
								aria-label={t("annotate.text")}
								data-testid="annotate-text-input"
								value={textDraft.text}
								rows={textDraft.text.split("\n").length}
								onPointerDown={(event) => event.stopPropagation()}
								onChange={(event) => setTextDraft({ ...textDraft, text: event.target.value })}
								onKeyDown={(event) => {
									if (event.key === "Escape" || (event.key === "Enter" && !event.shiftKey)) {
										event.preventDefault();
										finishText();
									}
								}}
								className="absolute resize-none overflow-hidden whitespace-pre rounded border-none bg-black/25 p-0 outline outline-2 outline-[#34B27B]"
								style={{
									left: (textDraft.at.x - view.x) * scale,
									top: (textDraft.at.y - view.y) * scale,
									font: textFont(textDraft.size * scale),
									lineHeight: TEXT_LINE_HEIGHT,
									color: textDraft.color,
									caretColor: contrastColor("#111318"),
									width:
										Math.max(
											60,
											...textDraft.text
												.split("\n")
												.map((line) => measureText(line, textDraft.size)),
										) *
											scale +
										textDraft.size * scale,
								}}
							/>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
