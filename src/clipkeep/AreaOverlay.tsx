import { useEffect, useRef, useState } from "react";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import { directionOf } from "@/i18n/loader";
import type { OverlayInit, Rect } from "./types";

interface Point {
	x: number;
	y: number;
}

function rectBetween(a: Point, b: Point): Rect {
	return {
		x: Math.min(a.x, b.x),
		y: Math.min(a.y, b.y),
		width: Math.abs(a.x - b.x),
		height: Math.abs(a.y - b.y),
	};
}

/** Two frames later the picture is on the window. Hidden windows may get no frames, so don't rely on it. */
function whenDrawn(done: () => void) {
	const timer = setTimeout(done, 150);
	requestAnimationFrame(() =>
		requestAnimationFrame(() => {
			clearTimeout(timer);
			done();
		}),
	);
}

/** Below this a press counts as a click, which picks the whole screen. */
const CLICK_SLOP = 6;

export function AreaOverlay() {
	const { locale } = useI18n();
	const t = useScopedT("clipkeep");
	const [init, setInit] = useState<OverlayInit | null>(null);
	const [pointer, setPointer] = useState<Point | null>(null);
	const [start, setStart] = useState<Point | null>(null);
	const doneRef = useRef(false);

	useEffect(() => {
		void window.clipkeep.overlayInit().then(setInit);
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") window.clipkeep.overlayCancel();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);

	if (!init) return null;

	const rect = start && pointer ? rectBetween(start, pointer) : null;
	const dragging = rect !== null && (rect.width > CLICK_SLOP || rect.height > CLICK_SLOP);

	const finish = (end: Point) => {
		if (!start || doneRef.current) return;
		const chosen = rectBetween(start, end);
		const isClick = chosen.width <= CLICK_SLOP && chosen.height <= CLICK_SLOP;
		if (!isClick && (chosen.width < 8 || chosen.height < 8)) {
			// Too thin to be a useful capture: let them try again.
			setStart(null);
			return;
		}
		doneRef.current = true;
		window.clipkeep.overlayDone(isClick ? null : chosen);
	};

	return (
		<div
			data-testid="area-overlay"
			className="fixed inset-0 cursor-crosshair select-none overflow-hidden bg-black"
			onPointerDown={(event) => {
				if (event.button !== 0) {
					window.clipkeep.overlayCancel();
					return;
				}
				event.currentTarget.setPointerCapture(event.pointerId);
				const point = { x: event.clientX, y: event.clientY };
				setStart(point);
				setPointer(point);
			}}
			onPointerMove={(event) => setPointer({ x: event.clientX, y: event.clientY })}
			onPointerLeave={() => !start && setPointer(null)}
			onPointerUp={(event) => finish({ x: event.clientX, y: event.clientY })}
			onContextMenu={(event) => event.preventDefault()}
		>
			<img
				src={init.image}
				alt=""
				decoding="sync"
				draggable={false}
				className="pointer-events-none absolute inset-0 h-full w-full max-w-none"
				onLoad={() => whenDrawn(window.clipkeep.overlayDrawn)}
			/>
			{dragging ? (
				<div
					className="pointer-events-none absolute outline outline-2 outline-[#34B27B]"
					style={{
						left: rect.x,
						top: rect.y,
						width: rect.width,
						height: rect.height,
						boxShadow: "0 0 0 100vmax rgba(0,0,0,0.5)",
					}}
				>
					<span
						className="absolute left-0 whitespace-nowrap rounded bg-black/85 px-2 py-1 text-xs font-medium tabular-nums text-white"
						style={rect.y > 34 ? { top: -32 } : { top: 6, left: 6 }}
					>
						{Math.round(rect.width)} × {Math.round(rect.height)}
					</span>
				</div>
			) : (
				<>
					<div className="pointer-events-none absolute inset-0 bg-black/35" />
					{pointer && (
						<>
							<div
								className="pointer-events-none absolute top-0 h-full w-px bg-white/60"
								style={{ left: pointer.x }}
							/>
							<div
								className="pointer-events-none absolute left-0 h-px w-full bg-white/60"
								style={{ top: pointer.y }}
							/>
						</>
					)}
					<div
						dir={directionOf(locale)}
						className="pointer-events-none absolute left-1/2 top-10 -translate-x-1/2 whitespace-nowrap rounded-lg bg-black/85 px-4 py-2 text-sm text-white"
					>
						{t(init.mode === "record" ? "area.record" : "area.capture")}
					</div>
				</>
			)}
		</div>
	);
}
