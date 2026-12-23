import { createWriteStream, type WriteStream } from "node:fs";
import type { IpcMain } from "electron";
import { discardRecordingFile } from "../clipkeep/discard";

/**
 * Owns write streams for in-progress recordings, keyed by output file name.
 * MediaRecorder chunks are appended as they arrive so a long recording never
 * buffers the whole video in the renderer (#616 fix). File name is the key
 * because it's already exchanged across IPC and is unique per recording.
 */
export class RecordingStreamRegistry {
	private readonly streams = new Map<string, WriteStream>();
	/** For the problem log: a disk that can't keep up shows in the slowest write. */
	private readonly written = new Map<string, { parts: number; bytes: number; slowest: number }>();

	/**
	 * Open a write stream, resolving only on the `open` event so a bad path or
	 * permission error rejects here instead of becoming a silent chunk drop later,
	 * letting the renderer's fallback take over.
	 */
	async open(fileName: string, filePath: string): Promise<void> {
		await this.endStream(fileName);

		const ws = createWriteStream(filePath, { flags: "w" });
		await new Promise<void>((resolve, reject) => {
			const onError = (error: Error) => reject(error);
			ws.once("error", onError);
			ws.once("open", () => {
				ws.removeListener("error", onError);
				resolve();
			});
		});
		// Keep a lifetime listener so a late error logs instead of crashing the main
		// process with an unhandled 'error'. Per-write failures still surface in `append`.
		ws.on("error", (error) => {
			console.error(`[recording-stream] ${fileName}:`, error);
		});

		this.streams.set(fileName, ws);
		this.written.set(fileName, { parts: 0, bytes: 0, slowest: 0 });
	}

	has(fileName: string): boolean {
		return this.streams.has(fileName);
	}

	/** Append a chunk; rejects if no stream is open or the write fails. */
	async append(fileName: string, chunk: Buffer): Promise<void> {
		const ws = this.streams.get(fileName);
		if (!ws) {
			throw new Error(`No active recording stream for ${fileName}`);
		}
		const startedAt = performance.now();
		await new Promise<void>((resolve, reject) => {
			ws.write(chunk, (error) => (error ? reject(error) : resolve()));
		});
		const written = this.written.get(fileName);
		if (!written) return;
		written.parts += 1;
		written.bytes += chunk.length;
		written.slowest = Math.max(written.slowest, performance.now() - startedAt);
	}

	/**
	 * Flush and close the stream, keeping the file. Returns true if a stream was
	 * open (streamed to disk) or false if the caller still needs to write its buffer.
	 */
	async finalize(fileName: string): Promise<boolean> {
		const ws = this.streams.get(fileName);
		if (!ws) {
			return false;
		}
		this.streams.delete(fileName);
		// Closing fails when the disk filled up. What was written before that is still a recording.
		await closeStream(ws);
		const { parts, bytes, slowest } = this.written.get(fileName) ?? {};
		this.written.delete(fileName);
		if (parts && bytes) {
			console.info(
				`[recording-stream] wrote ${(bytes / 1024 ** 2).toFixed(1)} MB in ${parts} parts, the slowest in ${Math.round(slowest ?? 0)} ms`,
			);
		}
		return true;
	}

	/** Flush and close every stream, keeping the files. */
	async finalizeAll(): Promise<void> {
		await Promise.all([...this.streams.keys()].map((fileName) => this.finalize(fileName)));
	}

	/**
	 * Close the stream (if any) and delete the partial file, so a discarded or
	 * failed recording doesn't leak descriptors or orphan partial files on disk.
	 */
	async discard(fileName: string, filePath: string): Promise<void> {
		await this.endStream(fileName);
		await discardRecordingFile(filePath);
	}

	private async endStream(fileName: string): Promise<void> {
		const ws = this.streams.get(fileName);
		if (!ws) {
			return;
		}
		this.streams.delete(fileName);
		await closeStream(ws);
	}
}

/** Wait until a stream lets go of its file, whether or not everything could be written. */
async function closeStream(ws: WriteStream): Promise<void> {
	if (ws.closed) return;
	await new Promise<void>((resolve) => {
		ws.once("close", () => resolve());
		if (!ws.destroyed) ws.end();
	});
}

/**
 * Register the streaming IPC handlers. Thin wrappers that translate the
 * registry's throw-on-failure contract into the `{ success, error }` shape the
 * renderer expects.
 */
export function registerRecordingStreamHandlers(
	ipcMain: IpcMain,
	registry: RecordingStreamRegistry,
	resolveRecordingOutputPath: (fileName: string) => string,
): void {
	ipcMain.handle(
		"open-recording-stream",
		async (_, fileName: string): Promise<{ success: boolean; error?: string }> => {
			try {
				await registry.open(fileName, resolveRecordingOutputPath(fileName));
				return { success: true };
			} catch (error) {
				return { success: false, error: String(error) };
			}
		},
	);

	ipcMain.handle(
		"append-recording-chunk",
		async (
			_,
			fileName: string,
			chunk: ArrayBuffer,
		): Promise<{ success: boolean; error?: string }> => {
			try {
				await registry.append(fileName, Buffer.from(chunk));
				return { success: true };
			} catch (error) {
				return { success: false, error: String(error) };
			}
		},
	);

	ipcMain.handle(
		"close-recording-stream",
		async (
			_,
			fileName: string,
			keepFile: boolean,
		): Promise<{ success: boolean; error?: string }> => {
			try {
				if (keepFile) await registry.finalize(fileName);
				else await registry.discard(fileName, resolveRecordingOutputPath(fileName));
				return { success: true };
			} catch (error) {
				return { success: false, error: String(error) };
			}
		},
	);
}
