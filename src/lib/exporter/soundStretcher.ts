/** A stretch of the recording that is kept, and the speed it plays at. */
export interface KeptPiece {
	startSec: number;
	endSec: number;
	speed: number;
}

/** Length of the bits of sound that are put together. Long enough for the lowest voices. */
const HOP_SEC = 0.02;
/** How far a bit may be moved to make its wave line up with the one before. */
const SEARCH_SEC = 0.01;

/**
 * Plays sound faster or slower at the same pitch (WSOLA): it takes short bits further apart or
 * closer together than they were, each from where it lines up best, and fades from one to the next.
 */
export class SoundStretcher {
	private readonly hop: number;
	private readonly search: number;
	private readonly fadeIn: Float32Array;
	private readonly buffers: Float32Array[];
	/** All channels in one, to find out where the sound lines up. */
	private mono: Float32Array = new Float32Array(0);
	/** Which sample of the piece the buffers start with, and how many they hold. */
	private base = 0;
	private held = 0;
	private hops = 0;
	private last = 0;

	constructor(
		channels: number,
		sampleRate: number,
		private readonly speed: number,
	) {
		this.hop = Math.max(8, Math.round(sampleRate * HOP_SEC));
		this.search = Math.round(sampleRate * SEARCH_SEC);
		this.fadeIn = Float32Array.from(
			{ length: this.hop },
			(_, i) => 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / this.hop),
		);
		this.buffers = Array.from({ length: channels }, () => new Float32Array(0));
	}

	/** Takes the next samples and gives back what is ready. */
	push(planes: Float32Array[]): Float32Array[] {
		this.append(planes, planes[0]?.length ?? 0);
		const ready: Float32Array[][] = [];
		while (this.end >= this.needed()) ready.push(this.next());
		return join(ready, this.buffers.length);
	}

	/** The rest, once all of the sound has been pushed. It can be a bit longer than the sound was. */
	finish(): Float32Array[] {
		const end = this.end;
		const ready: Float32Array[][] = [];
		while (this.hops * this.hop * this.speed < end) {
			const missing = this.needed() - this.end;
			if (missing > 0) this.append([], missing);
			ready.push(this.next());
		}
		return join(ready, this.buffers.length);
	}

	private get end() {
		return this.base + this.held;
	}
	private ideal() {
		return Math.round(this.hops * this.hop * this.speed);
	}
	private needed() {
		return Math.max(this.last + 2 * this.hop, this.ideal() + this.search + this.hop);
	}

	private append(planes: Float32Array[], count: number) {
		// What comes before both the end of the last bit and the next search isn't needed any more.
		const from = Math.min(this.last + this.hop, this.ideal() - this.search);
		const drop = Math.min(this.held, Math.max(0, (this.hops ? from : 0) - this.base));
		const grow = (old: Float32Array) => {
			const size = this.held - drop + count;
			const next = size > old.length ? new Float32Array(size * 2) : old;
			if (next === old) old.copyWithin(0, drop, this.held);
			else next.set(old.subarray(drop, this.held));
			next.fill(0, this.held - drop, size);
			return next;
		};
		this.mono = grow(this.mono);
		const at = this.held - drop;
		for (let channel = 0; channel < this.buffers.length; channel++) {
			this.buffers[channel] = grow(this.buffers[channel]);
			const plane = planes[channel];
			if (!plane) continue;
			this.buffers[channel].set(plane, at);
			// Not in equal parts, or two channels that are each other's opposite would leave nothing.
			const share = 1 / (1 + channel / 2);
			for (let i = 0; i < plane.length; i++) this.mono[at + i] += plane[i] * share;
		}
		this.base += drop;
		this.held = at + count;
	}

	private next(): Float32Array[] {
		const { hop, fadeIn } = this;
		// The first bit starts where the sound does. There is nothing to line it up with.
		const follows = this.hops === 0 ? 0 : this.last + hop;
		const position = this.hops === 0 ? 0 : this.bestPosition(follows);
		const out = this.buffers.map((buffer) => {
			const old = buffer.subarray(follows - this.base, follows - this.base + hop);
			const fresh = buffer.subarray(position - this.base, position - this.base + hop);
			return Float32Array.from(old, (value, i) => value + (fresh[i] - value) * fadeIn[i]);
		});
		this.last = position;
		this.hops++;
		return out;
	}

	/** Where, close to where it should be, the sound goes on most like the last bit would have. */
	private bestPosition(follows: number): number {
		const ideal = this.ideal();
		const lowest = Math.max(this.base, ideal - this.search);
		const highest = ideal + this.search;
		let best = ideal;
		let bestScore = this.likeness(follows, ideal, 4);
		const look = (from: number, to: number, step: number, stride: number) => {
			for (
				let position = Math.max(lowest, from);
				position <= Math.min(highest, to);
				position += step
			) {
				const score = this.likeness(follows, position, stride);
				if (score > bestScore) {
					best = position;
					bestScore = score;
				}
			}
		};
		look(lowest, highest, 4, 4);
		const rough = best;
		bestScore = this.likeness(follows, rough, 2);
		look(rough - 3, rough + 3, 1, 2);
		return best;
	}

	private likeness(a: number, b: number, stride: number): number {
		const { mono, base, hop } = this;
		let product = 0;
		let energy = 1e-9;
		for (let i = 0; i < hop; i += stride) {
			const value = mono[b - base + i];
			product += mono[a - base + i] * value;
			energy += value * value;
		}
		return product / Math.sqrt(energy);
	}
}

function join(parts: Float32Array[][], channels: number): Float32Array[] {
	const length = parts.reduce((sum, part) => sum + part[0].length, 0);
	return Array.from({ length: channels }, (_, channel) => {
		const whole = new Float32Array(length);
		let at = 0;
		for (const part of parts) {
			whole.set(part[channel], at);
			at += part[channel].length;
		}
		return whole;
	});
}

/**
 * Turns the sound of a recording into that of the finished video, piece by piece. Each piece comes
 * out exactly as long as its picture, so the two can't drift apart.
 */
export class PieceByPiece {
	private index = 0;
	private stretcher: SoundStretcher | null = null;
	/** Samples of the recording that were taken, and of the video that were given. */
	private cursor = 0;
	private given = 0;
	/** Where the sound of the pieces so far ends in the video, in seconds. */
	private endSec = 0;

	constructor(
		private readonly pieces: KeptPiece[],
		private readonly channels: number,
		private readonly sampleRate: number,
		private readonly give: (planes: Float32Array[]) => void,
	) {}

	/** The sound that starts at this sample of the recording. Where some is missing, it is silent. */
	push(start: number, planes: Float32Array[]) {
		const jitter = this.sampleRate * 0.02;
		if (start > this.cursor + jitter) {
			// In parts, because a recording can be silent for an hour.
			while (this.cursor < start) this.take(null, Math.min(this.sampleRate, start - this.cursor));
		}
		const skip = start < this.cursor - jitter ? this.cursor - start : 0;
		const count = (planes[0]?.length ?? 0) - skip;
		if (count > 0)
			this.take(
				planes.map((plane) => plane.subarray(skip)),
				count,
			);
	}

	/** No more sound. What is left of the last piece still comes out. */
	finish() {
		if (this.stretcher) this.close(this.cursor / this.sampleRate);
	}

	private take(planes: Float32Array[] | null, count: number) {
		const from = this.cursor;
		const to = from + count;
		while (this.index < this.pieces.length) {
			const { startSec, endSec, speed } = this.pieces[this.index];
			const pieceEnd = Math.round(endSec * this.sampleRate);
			const begin = Math.max(from, Math.round(startSec * this.sampleRate));
			const end = Math.min(to, pieceEnd);
			if (begin < end) {
				this.stretcher ??= new SoundStretcher(this.channels, this.sampleRate, speed);
				const part = Array.from({ length: this.channels }, (_, channel) => {
					const plane = planes?.[channel];
					return plane ? plane.subarray(begin - from, end - from) : new Float32Array(end - begin);
				});
				const pieceEnds = this.endSec + (endSec - startSec) / speed;
				this.pass(
					speed === 1 ? part : this.stretcher.push(part),
					Math.round(pieceEnds * this.sampleRate),
				);
			}
			if (to < pieceEnd) break;
			this.close(endSec);
		}
		this.cursor = to;
	}

	private pass(planes: Float32Array[], limit: number) {
		const length = Math.min(planes[0].length, limit - this.given);
		if (length <= 0) return;
		this.give(planes.map((plane) => plane.subarray(0, length)));
		this.given += length;
	}

	private close(untilSec: number) {
		const { startSec, speed } = this.pieces[this.index];
		this.endSec += Math.max(0, untilSec - startSec) / speed;
		const end = Math.round(this.endSec * this.sampleRate);
		if (this.stretcher && speed !== 1) this.pass(this.stretcher.finish(), end);
		while (this.given < end) {
			const length = Math.min(this.sampleRate, end - this.given);
			this.pass(
				Array.from({ length: this.channels }, () => new Float32Array(length)),
				end,
			);
		}
		this.stretcher = null;
		this.index++;
	}
}
