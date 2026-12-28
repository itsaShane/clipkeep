import { createHash } from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { pipeline } from "node:stream/promises";
import tls from "node:tls";
import zlib from "node:zlib";
import { SaidError } from "../i18n";

/**
 * Besides google.ts, the only code in ClipKeep that goes online: it asks GitHub for the newest
 * release and downloads it. The windows and Chromium stay cut off (see main.ts). GitHub sees an
 * internet address and the name ClipKeep, nothing about the person, this computer or its captures.
 */
const REPOSITORY = "itsaShane/clipkeep";
const LATEST = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const isGitHub = ({ protocol, hostname }: URL) =>
	protocol === "https:" &&
	(hostname === "github.com" ||
		hostname === "api.github.com" ||
		hostname.endsWith(".githubusercontent.com"));
const PATIENCE_MS = 20_000;
const MAX_ANSWER = 5 * 1024 ** 2;
const MAX_DOWNLOAD = 1024 ** 3;

export interface Release {
	version: string;
	file: string;
	url: string;
	size: number;
	sha256: string;
}

export const releasePage = (version?: string) =>
	`https://github.com/${REPOSITORY}/releases/${version ? `tag/v${version}` : "latest"}`;

const numbers = (version: string) => version.split(".").map(Number);
export function isNewer(version: string, than: string): boolean {
	const [a, b] = [numbers(version), numbers(than)];
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
	}
	return false;
}

/** What each system's file is called in a release. */
function fileFor(version: string, platform: string, arch: string): string | null {
	if (platform === "win32") return `ClipKeep-Windows-Setup-${version}.zip`;
	if (platform !== "darwin") return null;
	return `ClipKeep-Mac-${arch === "arm64" ? "AppleSilicon" : "Intel"}-${version}.zip`;
}

/** Null when GitHub has nothing newer. */
export function readRelease(
	answer: unknown,
	current: string,
	platform: string,
	arch: string,
): Release | null {
	const { tag_name, draft, prerelease, assets } = (answer ?? {}) as Record<string, unknown>;
	const version = /^v?(\d{1,5}\.\d{1,5}\.\d{1,5})$/.exec(String(tag_name))?.[1];
	if (!version) throw new SaidError("updates.badAnswer");
	if (draft || prerelease || !isNewer(version, current)) return null;
	const file = fileFor(version, platform, arch);
	const asset = (Array.isArray(assets) ? assets : []).find((one) => file && one?.name === file);
	if (!file || !asset) {
		throw new SaidError("updates.wrongComputer", { version });
	}
	const sha256 = /^sha256:([0-9a-f]{64})$/.exec(asset.digest)?.[1];
	const size = Number(asset.size);
	if (!sha256 || !(size > 0 && size <= MAX_DOWNLOAD)) {
		throw new SaidError("updates.cantCheck", { version });
	}
	return { version, file, url: String(asset.browser_download_url), size, sha256 };
}

/** Also trust what the system trusts: many offices inspect traffic with their own certificate. */
export function certificates(): string[] | undefined {
	try {
		return [...tls.rootCertificates, ...tls.getCACertificates("system")];
	} catch {
		return undefined;
	}
}

async function open(address: string): Promise<IncomingMessage> {
	const ca = certificates();
	let url = new URL(address);
	for (let hops = 0; hops < 5; hops++) {
		if (!isGitHub(url)) throw new Error(`Refused to connect to ${url.hostname}`);
		const response = await new Promise<IncomingMessage>((resolve, reject) => {
			const request = https.get(url, { ca, headers: { "User-Agent": "ClipKeep" } }, resolve);
			request.setTimeout(PATIENCE_MS, () => request.destroy(new SaidError("updates.noAnswer")));
			request.on("error", reject);
		});
		const { statusCode = 0, headers } = response;
		if (statusCode === 200) return response;
		response.resume();
		if (statusCode < 300 || statusCode >= 400 || !headers.location) {
			throw new SaidError("updates.errorCode", { code: statusCode });
		}
		url = new URL(headers.location, url);
	}
	throw new SaidError("updates.noAnswer", undefined, "GitHub kept pointing somewhere else");
}

export async function findRelease(current: string, platform: string, arch: string) {
	let text = "";
	const response = await open(LATEST);
	response.setEncoding("utf8");
	for await (const chunk of response) {
		text += chunk;
		if (text.length > MAX_ANSWER) {
			throw new SaidError("updates.badAnswer", undefined, "GitHub's answer is too long");
		}
	}
	return readRelease(JSON.parse(text), current, platform, arch);
}

/** Leaves a file at `target` only when it is exactly what the release says it is. */
export async function downloadRelease(
	release: Release,
	target: string,
	onProgress: (part: number) => void,
): Promise<void> {
	const part = `${target}.part`;
	const hash = createHash("sha256");
	let received = 0;
	try {
		await pipeline(
			await open(release.url),
			async function* (chunks: AsyncIterable<Buffer>) {
				for await (const chunk of chunks) {
					received += chunk.length;
					if (received > release.size) {
						throw new SaidError(
							"updates.badDownload",
							undefined,
							"The download is longer than it should be",
						);
					}
					hash.update(chunk);
					onProgress(received / release.size);
					yield chunk;
				}
			},
			fs.createWriteStream(part),
		);
		if (received !== release.size || hash.digest("hex") !== release.sha256) {
			throw new SaidError("updates.badDownload");
		}
		await fs.promises.rename(part, target);
	} catch (error) {
		await fs.promises.rm(part, { force: true }).catch(() => undefined);
		throw error;
	}
}

/** The contents of the one .exe in a zip file. */
export function unzipSetup(zip: Buffer): Buffer {
	const bad = () =>
		new SaidError(
			"updates.badDownload",
			undefined,
			"The download isn't a zip file with a setup in it",
		);
	const end = zip.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
	if (end < 0) throw bad();
	let at = zip.readUInt32LE(end + 16);
	for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
		if (zip.readUInt32LE(at) !== 0x02014b50) throw bad();
		const method = zip.readUInt16LE(at + 10);
		const checksum = zip.readUInt32LE(at + 16);
		const packed = zip.readUInt32LE(at + 20);
		const nameLength = zip.readUInt16LE(at + 28);
		const local = zip.readUInt32LE(at + 42);
		if (zip.toString("utf8", at + 46, at + 46 + nameLength).endsWith(".exe")) {
			const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
			const data = zip.subarray(from, from + packed);
			const setup = method === 0 ? data : zlib.inflateRawSync(data);
			if (zlib.crc32(setup) !== checksum) throw bad();
			return setup;
		}
		at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
	}
	throw bad();
}
