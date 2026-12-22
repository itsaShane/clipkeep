// @vitest-environment node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadRelease, findRelease, isNewer, readRelease, unzipSetup } from "./release";

const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const setup = Buffer.from(`MZ${"a setup file ".repeat(5000)}`);
let zip: Buffer;
let dir: string;
let server: http.Server;
/** What stands in for GitHub answers, by address, and what it was asked. */
let answers: Record<string, { status?: number; to?: string; body?: Buffer | string }>;
let asked: http.IncomingMessage[];

const FILE = "ClipKeep-Windows-Setup-0.2.0.zip";
const DOWNLOAD = `https://github.com/itsaShane/clipkeep/releases/download/v0.2.0/${FILE}`;
const LATEST = "https://api.github.com/repos/itsaShane/clipkeep/releases/latest";
const answer = (extra: object = {}, asset: object = {}) => ({
	tag_name: "v0.2.0",
	draft: false,
	prerelease: false,
	assets: [
		{
			name: FILE,
			size: zip.length,
			digest: `sha256:${sha(zip)}`,
			browser_download_url: DOWNLOAD,
			...asset,
		},
	],
	...extra,
});

beforeAll(async () => {
	dir = fs.mkdtempSync(path.join(tmpdir(), "clipkeep-release-"));
	fs.writeFileSync(path.join(dir, "readme.txt"), "hello");
	fs.writeFileSync(path.join(dir, "ClipKeep-Windows-Setup-0.2.0.exe"), setup);
	execFileSync("zip", ["-q", "a.zip", "readme.txt", "ClipKeep-Windows-Setup-0.2.0.exe"], {
		cwd: dir,
	});
	zip = fs.readFileSync(path.join(dir, "a.zip"));
	server = http.createServer((request, response) => {
		asked.push(request);
		const { status = 200, to, body } = answers[String(request.headers["x-for"])] ?? { status: 404 };
		response.writeHead(to ? 302 : status, to ? { location: to } : {});
		response.end(body);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	vi.spyOn(https, "get").mockImplementation(((
		url: URL,
		{ headers }: { headers: object },
		callback: (response: http.IncomingMessage) => void,
	) =>
		http.get(
			`http://127.0.0.1:${port}/`,
			{ headers: { ...headers, "x-for": url.href } },
			callback,
		)) as unknown as typeof https.get);
});
beforeEach(() => {
	answers = {};
	asked = [];
});
afterAll(() => {
	server.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("finding a release", () => {
	it("compares versions as numbers", () => {
		expect(isNewer("0.1.10", "0.1.9")).toBe(true);
		expect(isNewer("1.0", "0.9.9")).toBe(true);
		expect(isNewer("0.1.8", "0.1.8")).toBe(false);
		expect(isNewer("0.1.7", "0.1.8")).toBe(false);
	});

	it("picks this computer's file, and nothing that isn't newer and published", () => {
		const read = (value: object, current = "0.1.8", platform = "win32") =>
			readRelease(value, current, platform, "x64");
		expect(read(answer())).toMatchObject({ version: "0.2.0", file: FILE });
		expect(read(answer(), "0.2.0")).toBeNull();
		expect(read(answer({ prerelease: true }))).toBeNull();
		expect(read(answer({ draft: true }))).toBeNull();
		expect(() => read(answer(), "0.1.8", "darwin")).toThrow("not for this kind of computer");
		expect(() => read(answer({}, { digest: null }))).toThrow("can't be checked");
		expect(() => read({ message: "Not Found" })).toThrow("wasn't a ClipKeep release");
		const mac = answer({}, { name: "ClipKeep-Mac-AppleSilicon-0.2.0.zip" });
		expect(readRelease(mac, "0.1.8", "darwin", "arm64")?.version).toBe("0.2.0");
	});

	it("tells GitHub nothing but the name of the app", async () => {
		answers[LATEST] = { body: JSON.stringify(answer()) };
		expect((await findRelease("0.1.8", "win32", "x64"))?.url).toBe(DOWNLOAD);
		const { "x-for": _for, host: _host, connection: _connection, ...headers } = asked[0].headers;
		expect(headers).toEqual({ "user-agent": "ClipKeep" });
	});

	it("says when GitHub refuses", async () => {
		answers[LATEST] = { status: 403 };
		await expect(findRelease("0.1.8", "win32", "x64")).rejects.toThrow("error 403");
	});
});

describe("downloading a release", () => {
	const target = () => path.join(dir, "update.zip");
	const release = (extra: object = {}) => ({
		version: "0.2.0",
		file: FILE,
		url: DOWNLOAD,
		size: zip.length,
		sha256: sha(zip),
		...extra,
	});
	const left = () => fs.readdirSync(dir).filter((name) => name.startsWith("update"));
	beforeEach(() => fs.rmSync(target(), { force: true }));

	it("follows GitHub to its download server and unpacks the setup", async () => {
		const there = "https://release-assets.githubusercontent.com/one";
		answers[DOWNLOAD] = { to: there };
		answers[there] = { body: zip };
		const parts: number[] = [];
		await downloadRelease(release(), target(), (part) => parts.push(part));
		expect(parts.at(-1)).toBe(1);
		expect(unzipSetup(fs.readFileSync(target())).equals(setup)).toBe(true);
	});

	it("keeps nothing that was changed, cut short or too long", async () => {
		const changed = Buffer.from(zip);
		changed[100] ^= 1;
		for (const body of [changed, zip.subarray(0, 500), Buffer.concat([zip, zip])]) {
			answers[DOWNLOAD] = { body };
			await expect(downloadRelease(release(), target(), () => undefined)).rejects.toThrow();
			expect(left()).toEqual([]);
		}
	});

	it("doesn't follow GitHub to another site, or to an address without encryption", async () => {
		for (const to of [
			"https://example.com/x",
			"http://github.com/x",
			"https://github.com.example.com/x",
			"https://evilgithubusercontent.com/x",
		]) {
			asked = [];
			answers[DOWNLOAD] = { to };
			answers[to] = { body: zip };
			await expect(downloadRelease(release(), target(), () => undefined)).rejects.toThrow(
				"Refused to connect",
			);
			expect(asked).toHaveLength(1);
		}
		expect(left()).toEqual([]);
	});

	it("refuses a zip file without a setup in it", () => {
		expect(() => unzipSetup(Buffer.from("not a zip file"))).toThrow("isn't a zip file");
	});
});
