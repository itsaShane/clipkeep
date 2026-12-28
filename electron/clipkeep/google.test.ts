// @vitest-environment node
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type FakeGoogle, startFakeGoogle } from "../../tests/fixtures/fakeGoogle";
import {
	askProgress,
	findFolder,
	isSession,
	renewAccess,
	revoke,
	sendFile,
	signIn,
	startUpload,
	whoIs,
} from "./google";

const client = { id: "client", secret: "not really secret" };
const texts = { done: "Done <b>", failed: "Failed" };
const data = randomBytes(3 * 1024 ** 2);
let google: FakeGoogle;
let dir: string;
let video: string;

beforeAll(() => {
	dir = fs.mkdtempSync(path.join(tmpdir(), "clipkeep-google-"));
	video = path.join(dir, "video.mp4");
	fs.writeFileSync(video, data);
});
beforeEach(async () => {
	google = await startFakeGoogle();
	vi.spyOn(https, "request").mockImplementation(((url: URL, options: object) =>
		http.request(
			`http://127.0.0.1:${google.port}/${url.host}${url.pathname}${url.search}`,
			options,
		)) as unknown as typeof https.request);
});
afterEach(() => {
	google.stop();
	vi.restoreAllMocks();
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const never = () => new AbortController().signal;
/** The browser, once the person has said yes. */
const saysYes = (change: (back: URL) => void = () => undefined) => {
	const seen: { address?: URL; status?: number; page?: string } = {};
	const open = async (address: string) => {
		seen.address = new URL(address);
		const asked = seen.address.searchParams;
		const back = new URL(String(asked.get("redirect_uri")));
		back.searchParams.set("state", String(asked.get("state")));
		back.searchParams.set("code", "the-code");
		change(back);
		const answer = await fetch(back);
		seen.status = answer.status;
		seen.page = await answer.text();
	};
	return { open, seen };
};

describe("signing in", () => {
	it("asks for its own files only, and proves that it is the one who asked", async () => {
		const { open, seen } = saysYes();
		const { refreshToken, access } = await signIn(client, open, texts, never());
		expect(refreshToken).toBe("the-refresh-token");
		expect(access.expiresAt).toBeGreaterThan(Date.now());
		const asked = seen.address?.searchParams;
		expect(seen.address?.origin).toBe("https://accounts.google.com");
		expect(asked?.get("scope")).toBe("https://www.googleapis.com/auth/drive.file");
		expect(asked?.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
		const sent = google.tokens[0];
		expect(sent.get("code")).toBe("the-code");
		expect(sent.get("redirect_uri")).toBe(asked?.get("redirect_uri"));
		const proof = createHash("sha256").update(String(sent.get("code_verifier")));
		expect(proof.digest("base64url")).toBe(asked?.get("code_challenge"));
		expect(seen.page).toContain("Done &#60;b&#62;");
		// Nobody is listening any more.
		await expect(fetch(String(asked?.get("redirect_uri")))).rejects.toThrow();
	});

	it("ignores an answer that isn't to its own question", async () => {
		const stop = new AbortController();
		const { open, seen } = saysYes((back) => back.searchParams.set("state", "another"));
		const signingIn = signIn(client, open, texts, stop.signal);
		signingIn.catch(() => undefined);
		await vi.waitFor(() => expect(seen.status).toBe(404));
		expect(google.tokens).toEqual([]);
		stop.abort(new Error("Called off"));
		await expect(signingIn).rejects.toThrow("Called off");
	});

	it("says so when the person says no, or leaves out Google Drive", async () => {
		const { open } = saysYes((back) => {
			back.searchParams.delete("code");
			back.searchParams.set("error", "access_denied");
		});
		await expect(signIn(client, open, texts, never())).rejects.toThrow("access_denied");
		google.scope = "openid";
		await expect(signIn(client, saysYes().open, texts, never())).rejects.toThrow("wasn't allowed");
	});

	it("tells an access that has ended from a Google that can't be reached", async () => {
		google.refuse.push({ at: "/token", status: 400, reason: "invalid_grant" });
		await expect(renewAccess(client, "old")).rejects.toMatchObject({ kind: "signedOut" });
		google.refuse.push({ at: "/token", status: 503, reason: "busy" });
		await expect(renewAccess(client, "old")).rejects.toMatchObject({ kind: "later" });
		google.offline = true;
		await expect(renewAccess(client, "old")).rejects.toMatchObject({ kind: "later" });
	});

	it("ends the access at Google", async () => {
		await revoke("the-refresh-token");
		expect(google.revoked).toEqual(["the-refresh-token"]);
		google.refuse.push({ at: "/revoke", status: 400, reason: "invalid_token" });
		await revoke("the-refresh-token");
	});
});

describe("Drive", () => {
	const token = "access-1";
	const about = (folder: string) => ({
		name: "video.mp4",
		type: "video/mp4",
		size: data.length,
		folder,
	});
	const file = (from: number, onProgress: (sent: number) => void = () => undefined) => ({
		path: video,
		size: data.length,
		from,
		onProgress,
	});

	it("knows whose it is, and keeps one folder", async () => {
		expect(await whoIs(token)).toBe("someone@example.com");
		const folder = await findFolder(token, null);
		expect(await findFolder(token, null)).toBe(folder);
		expect(await findFolder(token, folder)).toBe(folder);
		expect(await findFolder(token, "a-folder-that-is-gone")).toBe(folder);
		expect(google.folders).toHaveLength(1);
	});

	it("sends a file, byte for byte", async () => {
		const session = await startUpload(token, about(await findFolder(token, null)));
		const sent: number[] = [];
		const done = await sendFile(
			session,
			file(0, (bytes) => sent.push(bytes)),
		);
		expect(sent.at(-1)).toBe(data.length);
		const there = google.files.get("id" in done ? done.id : "");
		expect(there?.name).toBe("video.mp4");
		expect(there?.data.equals(data)).toBe(true);
	});

	it("goes on where a lost connection left off", async () => {
		const session = await startUpload(token, about(await findFolder(token, null)));
		google.cutAfter = 1_000_000;
		await expect(sendFile(session, file(0))).rejects.toMatchObject({ kind: "later" });
		const progress = await askProgress(session, data.length);
		expect(progress).toEqual({ received: 1_000_000 });
		const done = await sendFile(session, file(1_000_000));
		expect(google.files.get("id" in done ? done.id : "")?.data.equals(data)).toBe(true);
		expect(await askProgress(session, data.length)).toHaveProperty("id");
	});

	it("knows what a refusal means", async () => {
		const start = () => startUpload(token, about("folder"));
		for (const [status, reason, kind] of [
			[403, "storageQuotaExceeded", "full"],
			[403, "userRateLimitExceeded", "later"],
			[403, "insufficientPermissions", "refused"],
			[401, "authError", "signedOut"],
			[404, "notFound", "gone"],
			[500, "backendError", "later"],
		] as const) {
			google.refuse.push({ at: "/upload/", status, reason });
			await expect(start()).rejects.toMatchObject({ kind, status });
		}
	});

	it("says nothing about a reason that Google doesn't give", async () => {
		google.refuse.push({ at: "/upload/", status: 500, reason: "" });
		await expect(startUpload(token, about("folder"))).rejects.toThrow(/^Google answered 500$/);
	});

	it("stops when it is called off", async () => {
		const session = await startUpload(token, about("folder"));
		const stop = new AbortController();
		const sending = sendFile(
			session,
			file(0, () => stop.abort(new Error("Called off"))),
			stop.signal,
		);
		await expect(sending).rejects.toThrow("Called off");
		expect(google.files.size).toBe(0);
	});

	it("only ever connects to Google", async () => {
		for (const session of [
			"https://example.com/upload/drive/v3/files?upload_id=1",
			"http://www.googleapis.com/upload/drive/v3/files?upload_id=1",
			"https://www.googleapis.com.example.com/upload/drive/v3/files?upload_id=1",
			"https://www.googleapis.com:444/upload/drive/v3/files?upload_id=1",
		]) {
			expect(isSession(session)).toBe(false);
			await expect(sendFile(session, file(0))).rejects.toThrow("Refused to connect");
		}
		expect(google.asked).toEqual([]);
	});
});
