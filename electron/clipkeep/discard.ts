import fs from "node:fs/promises";

/** Sits beside a recording that was thrown away but couldn't be deleted yet. */
export const DISCARDED = ".discarded";

/**
 * Delete a recording the person threw away. A virus scanner can hold on to a file that was just
 * written, so this tries for a moment, and otherwise leaves a mark: without it, the next start
 * would take the file for a recording that a crash cut off, and save it.
 */
export async function discardRecordingFile(filePath: string): Promise<void> {
	try {
		await fs.rm(filePath, { force: true, maxRetries: 5, retryDelay: 100 });
	} catch (error) {
		console.warn("[clipkeep] a discarded recording can't be deleted yet:", error);
		await fs.writeFile(`${filePath}${DISCARDED}`, "").catch(() => undefined);
		await fs.truncate(filePath).catch(() => undefined);
	}
}

/** Try the marked ones in a folder again. Returns the names to leave alone. */
export async function finishDiscarding(
	names: string[],
	pathOf: (name: string) => string,
): Promise<Set<string>> {
	const discarded = new Set<string>();
	for (const mark of names.filter((name) => name.endsWith(DISCARDED))) {
		const name = mark.slice(0, -DISCARDED.length);
		discarded.add(name);
		try {
			await fs.rm(pathOf(name), { force: true });
			await fs.rm(pathOf(mark), { force: true });
		} catch (error) {
			console.warn("[clipkeep] a discarded recording still can't be deleted:", error);
		}
	}
	return discarded;
}
