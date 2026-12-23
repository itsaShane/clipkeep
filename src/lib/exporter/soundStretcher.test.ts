import { describe, expect, it } from "vitest";
import { type KeptPiece, PieceByPiece } from "./soundStretcher";

const RATE = 48_000;

/** Sends sound through in parts of 1024 samples, as it comes from a file. */
function play(sound: Float32Array, pieces: KeptPiece[], offset = 0) {
	const out: number[] = [];
	const other: number[] = [];
	const player = new PieceByPiece(pieces, 2, RATE, ([left, right]) => {
		for (const value of left) out.push(value);
		for (const value of right) other.push(value);
	});
	for (let at = 0; at < sound.length; at += 1024) {
		const part = sound.slice(at, at + 1024);
		player.push(offset + at, [part, part.map((value) => -value)]);
	}
	player.finish();
	return { out, other };
}
const tone = (seconds: number, hertz = 443.21) =>
	Float32Array.from({ length: seconds * RATE }, (_, i) =>
		Math.sin((2 * Math.PI * hertz * i) / RATE),
	);
/** Counts how often it goes up through zero. */
const pitch = (samples: number[]) =>
	(samples.filter((value, i) => i > 0 && samples[i - 1] < 0 && value >= 0).length * RATE) /
	samples.length;
const loudness = (samples: number[]) =>
	Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);

describe("sound at another speed", () => {
	it.each([
		0.1, 0.5, 0.75, 1.25, 1.5, 2, 5, 16,
	])("keeps its pitch and loudness, and is as long as the picture, at %s times", (speed) => {
		const { out, other } = play(tone(4), [{ startSec: 0, endSec: 4, speed }]);
		expect(out).toHaveLength(Math.round((4 / speed) * RATE));
		expect(other).toHaveLength(out.length);
		expect(Math.abs(pitch(out) - 443.21)).toBeLessThan(4);
		expect(loudness(out)).toBeGreaterThan(0.65);
		expect(loudness(out)).toBeLessThan(0.75);
		expect(other[5000]).toBeCloseTo(-out[5000]);
	});

	it("starts right away and stays in time over many pieces", () => {
		const clicks = new Float32Array(6 * RATE);
		// A short noise at the start of each second.
		for (let second = 0; second < 6; second++) {
			for (let i = 0; i < 2400; i++) clicks[second * RATE + i] = Math.sin(i * i);
		}
		const { out } = play(clicks, [
			{ startSec: 0, endSec: 1, speed: 1 },
			{ startSec: 1, endSec: 3, speed: 2 },
			{ startSec: 4, endSec: 5, speed: 0.5 },
			{ startSec: 5, endSec: 6, speed: 1 },
		]);
		expect(out).toHaveLength(5 * RATE);
		for (const second of [0, 1, 1.5, 2, 4]) {
			const before = out.slice(
				Math.max(0, (second - 0.1) * RATE),
				Math.max(0, (second - 0.03) * RATE),
			);
			const after = out.slice(second * RATE, (second + 0.03) * RATE);
			expect(loudness(after), `at ${second}s`).toBeGreaterThan(0.3);
			if (before.length > 0) expect(loudness(before), `before ${second}s`).toBeLessThan(0.01);
		}
	});

	it("leaves sound at its own speed exactly as it is", () => {
		const sound = tone(2);
		const { out } = play(sound, [
			{ startSec: 0, endSec: 0.5, speed: 1 },
			{ startSec: 1, endSec: 2, speed: 1 },
		]);
		expect(out).toEqual([...sound.slice(0, RATE / 2), ...sound.slice(RATE)]);
	});

	it("is silent where the recording has no sound, and ends when it does", () => {
		const { out } = play(tone(1), [{ startSec: 0, endSec: 10, speed: 2 }], RATE);
		expect(out).toHaveLength(RATE);
		expect(loudness(out.slice(0, RATE * 0.45))).toBe(0);
		expect(loudness(out.slice(RATE * 0.55))).toBeGreaterThan(0.6);
	});
});
