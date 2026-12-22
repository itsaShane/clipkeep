import { type PointerEvent as ReactPointerEvent, useRef } from "react";
import {
	moveZoomBox,
	resizeZoomBox,
	type ZoomBox,
	type ZoomBoxCorner,
	zoomBoxRect,
} from "./videoPlayback/zoomBox";

type Grip = ZoomBoxCorner | "move";
const CORNERS: ZoomBoxCorner[] = ["nw", "ne", "sw", "se"];

/**
 * The part of the picture the selected zoom will show. Drag it to move it, or drag a corner to
 * change how far it zooms in. Pressing outside it brings it to the mouse.
 */
export function ZoomBoxOverlay({
	box,
	onChange,
	onCommit,
}: {
	box: ZoomBox;
	onChange: (box: ZoomBox) => void;
	onCommit: () => void;
}) {
	const areaRef = useRef<HTMLDivElement>(null);
	const dragRef = useRef<{
		grip: Grip;
		x: number;
		y: number;
		from: ZoomBox;
		changed: boolean;
	} | null>(null);

	const start = (grip: Grip, jump: boolean) => (event: ReactPointerEvent<HTMLElement>) => {
		const area = areaRef.current?.getBoundingClientRect();
		if (event.button !== 0 || !area) return;
		event.preventDefault();
		event.stopPropagation();
		event.currentTarget.setPointerCapture(event.pointerId);
		let from = box;
		if (jump) {
			const cx = (event.clientX - area.left) / area.width;
			const cy = (event.clientY - area.top) / area.height;
			from = moveZoomBox({ ...box, focus: { cx, cy } }, 0, 0);
			onChange(from);
		}
		dragRef.current = { grip, x: event.clientX, y: event.clientY, from, changed: jump };
	};
	const move = (event: ReactPointerEvent<HTMLElement>) => {
		const drag = dragRef.current;
		const area = areaRef.current?.getBoundingClientRect();
		if (!drag || !area) return;
		event.stopPropagation();
		const dx = (event.clientX - drag.x) / area.width;
		const dy = (event.clientY - drag.y) / area.height;
		if (!drag.changed && dx === 0 && dy === 0) return;
		drag.changed = true;
		onChange(
			drag.grip === "move"
				? moveZoomBox(drag.from, dx, dy)
				: resizeZoomBox(drag.from, drag.grip, dx, dy),
		);
	};
	const end = (event: ReactPointerEvent<HTMLElement>) => {
		const drag = dragRef.current;
		if (!drag) return;
		event.stopPropagation();
		dragRef.current = null;
		if (drag.changed) onCommit();
	};
	const handlers = (grip: Grip, jump = false) => ({
		onPointerDown: start(grip, jump),
		onPointerMove: move,
		onPointerUp: end,
		onPointerCancel: end,
	});
	const { left, top, size } = zoomBoxRect(box);

	return (
		<div
			ref={areaRef}
			className="pointer-events-auto absolute inset-0 cursor-crosshair touch-none"
			{...handlers("move", true)}
		>
			<div
				data-testid="zoom-box"
				className="absolute cursor-move rounded-md border-2 border-[#34B27B] bg-[#34B27B]/20"
				style={{
					left: `${left * 100}%`,
					top: `${top * 100}%`,
					width: `${size * 100}%`,
					height: `${size * 100}%`,
					// Above annotations, so that one lying under the box doesn't take the drag.
					zIndex: 2000,
				}}
				{...handlers("move")}
			>
				{/* Inside the box, because the preview cuts off anything past its own edge. */}
				{CORNERS.map((corner) => (
					<div
						key={corner}
						data-testid={`zoom-box-${corner}`}
						className="absolute flex h-6 w-6 items-center justify-center"
						style={{
							left: corner.endsWith("w") ? 0 : undefined,
							right: corner.endsWith("e") ? 0 : undefined,
							top: corner.startsWith("n") ? 0 : undefined,
							bottom: corner.startsWith("s") ? 0 : undefined,
							cursor: corner === "nw" || corner === "se" ? "nwse-resize" : "nesw-resize",
						}}
						{...handlers(corner)}
					>
						<div className="h-3 w-3 rounded-full border-2 border-[#34B27B] bg-white" />
					</div>
				))}
			</div>
		</div>
	);
}
