// @vitest-environment node
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { DISCARDED, discardRecordingFile, finishDiscarding } from "./discard";

let dir: string;
const at = (name: string) => path.join(dir, name);
beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), "clipkeep-discard-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

it("deletes a discarded recording and leaves nothing behind", async () => {
	await writeFile(at("a.webm"), "video");
	await discardRecordingFile(at("a.webm"));
	await discardRecordingFile(at("never-there.webm"));
	expect(await readdir(dir)).toEqual([]);
});

it("marks one that can't be deleted, and finishes the job later", async () => {
	// A folder can't be deleted as a file, which stands in for a file another program holds.
	await mkdir(at("b.webm"));
	await discardRecordingFile(at("b.webm"));
	expect(await readdir(dir)).toEqual(["b.webm", `b.webm${DISCARDED}`]);
	expect([...(await finishDiscarding(await readdir(dir), at))]).toEqual(["b.webm"]);
	expect(await readdir(dir)).toHaveLength(2);

	await rm(at("b.webm"), { recursive: true });
	await writeFile(at("b.webm"), "video");
	await writeFile(at("other.webm"), "video");
	expect([...(await finishDiscarding(await readdir(dir), at))]).toEqual(["b.webm"]);
	expect(await readdir(dir)).toEqual(["other.webm"]);
});
