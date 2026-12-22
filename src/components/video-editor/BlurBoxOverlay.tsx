import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import type { BlurRect } from "@/lib/blurRegion";

export interface FrameView {
	/** Where the whole, uncropped video frame currently sits in the preview, zoom included. */
	x: number;
	y: number;
	width: number;
	height: number;
}

type Grip = "move" | "nw" | "ne" | "sw" | "se";
const CORNERS: Exclude<Grip, "move">[] = ["nw", "ne", "sw", "se"];
const MIN_SIZE = 1;

function dragged(rect: BlurRect, grip: Grip, dx: number, dy: number): BlurRect {
	const limit = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
	if (grip === "move") {
		return {
			...rect,
			x: limit(rect.x + dx, 0, 100 - rect.width),
			y: limit(rect.y + dy, 0, 100 - rect.height),
		};
	}
	let left = rect.x;
	let top = rect.y;
	let right = rect.x + rect.width;
	let bottom = rect.y + rect.height;
	if (grip === "nw" || grip === "sw") left = limit(left + dx, 0, right - MIN_SIZE);
	else right = limit(right + dx, left + MIN_SIZE, 100);
	if (grip === "nw" || grip === "ne") top = limit(top + dy, 0, bottom - MIN_SIZE);
	else bottom = limit(bottom + dy, top + MIN_SIZE, 100);
	return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The outline and handles of the selected blur. The blur itself is drawn into the video, so this
 * follows wherever the zoom has moved the content to.
 */
export function BlurBoxOverlay({
	rect,
	oval,
	getView,
	onChange,
	onCommit,
}: {
	rect: BlurRect;
	oval: boolean;
	getView: () => FrameView | null;
	onChange: (rect: BlurRect) => void;
	onCommit: () => void;
}) {
	const [view, setView] = useState<FrameView | null>(null);
	const dragRef = useRef<{ grip: Grip; x: number; y: number; from: BlurRect } | null>(null);
	const getViewRef = useRef(getView);
	getViewRef.current = getView;

	useEffect(() => {
		let frame = 0;
		const follow = () => {
			const next = getViewRef.current();
			setView((current) =>
				current &&
				next &&
				current.x === next.x &&
				current.y === next.y &&
				current.width === next.width &&
				current.height === next.height
					? current
					: next,
			);
			frame = requestAnimationFrame(follow);
		};
		follow();
		return () => cancelAnimationFrame(frame);
	}, []);

	if (!view) return null;

	const start = (grip: Grip) => (event: ReactPointerEvent<HTMLElement>) => {
		event.preventDefault();
		event.stopPropagation();
		event.currentTarget.setPointerCapture(event.pointerId);
		dragRef.current = { grip, x: event.clientX, y: event.clientY, from: rect };
	};
	const move = (event: ReactPointerEvent<HTMLElement>) => {
		const drag = dragRef.current;
		if (!drag) return;
		event.stopPropagation();
		const dx = ((event.clientX - drag.x) / view.width) * 100;
		const dy = ((event.clientY - drag.y) / view.height) * 100;
		onChange(dragged(drag.from, drag.grip, dx, dy));
	};
	const end = (event: ReactPointerEvent<HTMLElement>) => {
		if (!dragRef.current) return;
		event.stopPropagation();
		dragRef.current = null;
		onCommit();
	};
	const handlers = (grip: Grip) => ({
		onPointerDown: start(grip),
		onPointerMove: move,
		onPointerUp: end,
		onPointerCancel: end,
	});

	return (
		<div
			data-testid="blur-box"
			className="pointer-events-auto absolute cursor-move touch-none"
			style={{
				left: view.x + (rect.x / 100) * view.width,
				top: view.y + (rect.y / 100) * view.height,
				width: (rect.width / 100) * view.width,
				height: (rect.height / 100) * view.height,
				zIndex: 2000,
			}}
			{...handlers("move")}
		>
			<div
				className="pointer-events-none absolute inset-0 border-2 border-[#34B27B]"
				style={{ borderRadius: oval ? "50%" : 0 }}
			/>
			{CORNERS.map((corner) => (
				<div
					key={corner}
					data-testid={`blur-box-${corner}`}
					className="absolute h-3 w-3 rounded-full border-2 border-[#34B27B] bg-white"
					style={{
						left: corner.endsWith("w") ? -6 : undefined,
						right: corner.endsWith("e") ? -6 : undefined,
						top: corner.startsWith("n") ? -6 : undefined,
						bottom: corner.startsWith("s") ? -6 : undefined,
						cursor: corner === "nw" || corner === "se" ? "nwse-resize" : "nesw-resize",
					}}
					{...handlers(corner)}
				/>
			))}
		</div>
	);
}
