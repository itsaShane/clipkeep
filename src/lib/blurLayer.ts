import { Container, Graphics, type Renderer, RenderTexture, Sprite, Texture } from "pixi.js";
import type { AnnotationRegion } from "@/components/video-editor/types";
import { blurBlockPx } from "./blurEffects";
import { blurRectAt, isBlurActive } from "./blurRegion";

const SOLID_COLORS = { black: 0x111318, white: 0xffffff };

interface Slot {
	group: Container;
	sprite: Sprite;
	oval: Graphics;
	/** Averaging passes, largest first. The last one has a single pixel per block. */
	passes: RenderTexture[];
	key: string;
}

/**
 * Hides parts of the video. Used by both the preview and the exporter, so what is hidden while
 * editing is hidden in the file.
 *
 * It sits inside the video's own container and is placed relative to the video sprite, so a box
 * stays on the same content through zooms, crops and padding. The original pixels under a box
 * are averaged down to one colour per block before anything is drawn over them, and the cover is
 * opaque, so they never reach the output.
 */
export class BlurLayer {
	readonly container = new Container();
	private slots: Slot[] = [];
	private stage = new Container();
	private brush = new Sprite();

	constructor() {
		this.stage.addChild(this.brush);
	}

	update(
		renderer: Renderer,
		video: Sprite,
		source: { width: number; height: number },
		regions: AnnotationRegion[],
		timeMs: number,
	) {
		const active = regions
			.filter((region) => isBlurActive(region, timeMs))
			.sort((a, b) => a.zIndex - b.zIndex);

		let used = 0;
		for (const region of active) {
			const rect = blurRectAt(region, timeMs);
			const left = Math.max(0, rect.x / 100);
			const top = Math.max(0, rect.y / 100);
			const width = Math.min(1, (rect.x + rect.width) / 100) - left;
			const height = Math.min(1, (rect.y + rect.height) / 100) - top;
			if (width <= 0 || height <= 0) continue;

			const slot = this.slot(used++);
			const data = region.blurData;
			const isSolid = data?.type === "solid";
			if (isSolid) {
				slot.sprite.texture = Texture.WHITE;
				slot.sprite.tint = SOLID_COLORS[data.color];
			} else {
				slot.sprite.texture = this.average(
					renderer,
					slot,
					video.texture,
					{ left, top, width, height },
					source,
					blurBlockPx(data, source.height),
					data?.type === "mosaic",
				);
				slot.sprite.tint = 0xffffff;
			}

			const x = video.x + left * video.width;
			const y = video.y + top * video.height;
			const w = width * video.width;
			const h = height * video.height;
			slot.sprite.position.set(x, y);
			slot.sprite.setSize(w, h);
			slot.oval.clear();
			if (data?.shape === "oval") {
				slot.oval.ellipse(x + w / 2, y + h / 2, w / 2, h / 2).fill({ color: 0xffffff });
				slot.group.mask = slot.oval;
			} else {
				slot.group.mask = null;
			}
			slot.oval.visible = data?.shape === "oval";
			slot.group.visible = true;
		}
		for (let i = used; i < this.slots.length; i++) this.slots[i].group.visible = false;
	}

	private slot(index: number): Slot {
		const existing = this.slots[index];
		if (existing) return existing;
		const group = new Container();
		const sprite = new Sprite();
		const oval = new Graphics();
		group.addChild(sprite, oval);
		this.container.addChild(group);
		const slot = { group, sprite, oval, passes: [], key: "" };
		this.slots.push(slot);
		return slot;
	}

	/** Shrink one part of the frame to a single averaged pixel per block. */
	private average(
		renderer: Renderer,
		slot: Slot,
		frame: Texture,
		part: { left: number; top: number; width: number; height: number },
		source: { width: number; height: number },
		block: number,
		hardEdges: boolean,
	): RenderTexture {
		const columns = Math.max(1, Math.round((part.width * source.width) / block));
		const rows = Math.max(1, Math.round((part.height * source.height) / block));
		// Each pass halves the picture. A bigger step would skip pixels rather than average them.
		const steps = Math.max(0, Math.ceil(Math.log2(block)) - 1);

		const key = `${columns}x${rows}x${steps}x${hardEdges}`;
		if (slot.key !== key) {
			for (const pass of slot.passes) pass.destroy(true);
			slot.passes = Array.from({ length: steps + 1 }, (_, index) => {
				const factor = 2 ** (steps - index);
				return RenderTexture.create({
					width: columns * factor,
					height: rows * factor,
					resolution: 1,
					antialias: false,
					scaleMode: hardEdges && index === steps ? "nearest" : "linear",
				});
			});
			slot.key = key;
		}

		slot.passes.forEach((target, index) => {
			if (index === 0) {
				this.brush.texture = frame;
				const fullWidth = target.width / part.width;
				const fullHeight = target.height / part.height;
				this.brush.setSize(fullWidth, fullHeight);
				this.brush.position.set(-part.left * fullWidth, -part.top * fullHeight);
			} else {
				this.brush.texture = slot.passes[index - 1];
				this.brush.setSize(target.width, target.height);
				this.brush.position.set(0, 0);
			}
			renderer.render({ container: this.stage, target, clear: true });
		});
		// The exporter destroys each frame after use, so don't hold on to it.
		this.brush.texture = Texture.EMPTY;
		return slot.passes[slot.passes.length - 1];
	}

	destroy() {
		for (const slot of this.slots) for (const pass of slot.passes) pass.destroy(true);
		this.slots = [];
		this.stage.destroy({ children: true });
		this.container.destroy({ children: true });
	}
}
