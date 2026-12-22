import type { Rect } from "./types";

/**
 * Work out which pixels of a captured frame belong to the chosen area. The area is in
 * display-independent pixels; the frame may be larger (HiDPI) or smaller (capped at 4K).
 * Edges are snapped to even numbers because H.264 needs even dimensions.
 */
export function regionToFrameRect(
	region: Rect,
	display: { width: number; height: number },
	frame: { width: number; height: number },
): Rect {
	const scaleX = frame.width / display.width;
	const scaleY = frame.height / display.height;
	const even = (value: number) => Math.floor(value / 2) * 2;
	const x = Math.max(0, even(region.x * scaleX));
	const y = Math.max(0, even(region.y * scaleY));
	return {
		x,
		y,
		width: Math.max(2, Math.min(even(frame.width) - x, even(region.width * scaleX))),
		height: Math.max(2, Math.min(even(frame.height) - y, even(region.height * scaleY))),
	};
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
