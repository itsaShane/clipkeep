import fs from "node:fs/promises";
import {
	ALL_FORMATS,
	Conversion,
	FilePathSource,
	FilePathTarget,
	Input,
	Mp4OutputFormat,
	Output,
} from "mediabunny";

/**
 * Re-wrap a browser recording as a normal MP4 with a duration and seek index. The
 * video itself is copied, not re-encoded, so this is quick and loses no quality.
 * Returns false (leaving no output) when the codecs can't go into an MP4 as they are.
 */
export async function remuxToMp4(sourcePath: string, targetPath: string): Promise<boolean> {
	const input = new Input({ source: new FilePathSource(sourcePath), formats: ALL_FORMATS });
	const dropPartialOutput = () => fs.unlink(targetPath).catch(() => undefined);
	try {
		const output = new Output({
			format: new Mp4OutputFormat({ fastStart: false }),
			target: new FilePathTarget(targetPath),
		});
		const conversion = await Conversion.init({ input, output });
		if (!conversion.isValid || conversion.discardedTracks.length > 0) {
			await output.cancel().catch(() => undefined);
			await dropPartialOutput();
			console.warn("[clipkeep] this recording's format can't go into an MP4, keeping it as it is");
			return false;
		}
		await conversion.execute();
		return true;
	} catch (error) {
		console.error("[clipkeep] could not convert recording to MP4:", error);
		await dropPartialOutput();
		return false;
	} finally {
		input.dispose();
	}
}

/** Whether there is a video in the file that can be played, in whatever format. */
export async function isReadableVideo(filePath: string): Promise<boolean> {
	const input = new Input({ source: new FilePathSource(filePath), formats: ALL_FORMATS });
	try {
		return (await input.getPrimaryVideoTrack()) !== null && (await input.computeDuration()) > 0;
	} catch {
		return false;
	} finally {
		input.dispose();
	}
}
