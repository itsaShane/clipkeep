import type { Rect } from "./types";

/**
 * Work out which pixels of a captured frame belong to the chosen area. The area is in
 * display-independent pixels; the frame may be larger (HiDPI) or smaller (capped at 4K).
 * Edges are snapped inwards to even numbers: H.264 needs even dimensions, and nothing outside
 * the area may show.
 */
export function regionToFrameRect(
	region: Rect,
	display: { width: number; height: number },
	frame: { width: number; height: number },
): Rect {
	const scaleX = frame.width / display.width;
	const scaleY = frame.height / display.height;
	// The small allowance keeps rounding in the multiplication from costing two pixels.
	const down = (value: number) => Math.floor(value / 2 + 1e-6) * 2;
	const up = (value: number) => Math.ceil(value / 2 - 1e-6) * 2;
	const x = Math.max(0, up(region.x * scaleX));
	const y = Math.max(0, up(region.y * scaleY));
	const right = Math.min(down(frame.width), down((region.x + region.width) * scaleX));
	const bottom = Math.min(down(frame.height), down((region.y + region.height) * scaleY));
	return { x, y, width: Math.max(2, right - x), height: Math.max(2, bottom - y) };
}

interface TrackProcessor {
	readable: ReadableStream<VideoFrame>;
}
interface TrackGenerator extends MediaStreamTrack {
	writable: WritableStream<VideoFrame>;
}
type InsertableStreams = {
	MediaStreamTrackProcessor: new (init: {
		track: MediaStreamTrack;
		maxBufferSize?: number;
	}) => TrackProcessor;
	MediaStreamTrackGenerator: new (init: { kind: "video" }) => TrackGenerator;
};

/**
 * Crop a screen track to one area. Frames are cropped before they reach the recorder,
 * so nothing outside the area is ever written to disk.
 */
export function cropVideoTrack(
	track: MediaStreamTrack,
	region: Rect,
	display: { width: number; height: number },
): { track: MediaStreamTrack; size: { width: number; height: number } } {
	const { MediaStreamTrackProcessor, MediaStreamTrackGenerator } =
		window as unknown as InsertableStreams;
	const processor = new MediaStreamTrackProcessor({ track, maxBufferSize: 2 });
	const generator = new MediaStreamTrackGenerator({ kind: "video" });

	const settings = track.getSettings();
	const size = regionToFrameRect(region, display, {
		width: settings.width ?? display.width,
		height: settings.height ?? display.height,
	});

	const cropper = new TransformStream<VideoFrame, VideoFrame>({
		transform(frame, controller) {
			const rect = regionToFrameRect(region, display, {
				width: frame.displayWidth,
				height: frame.displayHeight,
			});
			try {
				controller.enqueue(
					new VideoFrame(frame, {
						visibleRect: rect,
						// Hold one output size for the whole recording, even if the source changes.
						displayWidth: size.width,
						displayHeight: size.height,
						timestamp: frame.timestamp,
					}),
				);
			} finally {
				frame.close();
			}
		},
	});

	processor.readable
		.pipeThrough(cropper)
		.pipeTo(generator.writable)
		.catch(() => {
			// The pipe rejects when the recording stops and the track ends.
		});

	// Stopping the cropped track must also release the screen capture behind it.
	const stopGenerator = generator.stop.bind(generator);
	generator.stop = () => {
		stopGenerator();
		track.stop();
	};
	return { track: generator, size: { width: size.width, height: size.height } };
}
