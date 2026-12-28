import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { pipeline } from "node:stream/promises";
import { SaidError } from "../i18n";
import { certificates } from "./release";

/**
 * Everything ClipKeep says to Google, and only after the person connected an account. Like
 * release.ts it uses Node, because the windows and Chromium stay cut off. It can only reach the
 * two addresses below. The sign-in page itself opens in the person's own browser.
 */
const SIGN_IN = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const REVOKE = "https://oauth2.googleapis.com/revoke";
const DRIVE = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const HOSTS = ["oauth2.googleapis.com", "www.googleapis.com"];
/** Lets ClipKeep see the files it made itself, and no others. */
const SCOPE = "https://www.googleapis.com/auth/drive.file";
const FOLDER_TYPE = "application/vnd.google-apps.folder";

const PATIENCE_MS = 60_000;
const SIGN_IN_MS = 5 * 60_000;
const MAX_ANSWER = 1024 ** 2;

/** What Google calls this app. It ships with the app, so it proves nothing and opens nothing. */
export interface GoogleClient {
	id: string;
	secret: string;
}

export type TroubleKind =
	/** Not reached, or too busy: worth another try later. */
	| "later"
	/** The person took the access away, or it ran out. */
	| "signedOut"
	/** What was asked about isn't there any more. */
	| "gone"
	| "full"
	| "refused";

export class GoogleTrouble extends Error {
	constructor(
		readonly kind: TroubleKind,
		message: string,
		readonly status = 0,
	) {
		super(message);
	}
}

interface Question {
	method?: string;
	headers?: Record<string, string | number>;
	body?: string;
	/** Sent instead of `body`, from this byte on. */
	file?: { path: string; from: number; size: number; onProgress: (sent: number) => void };
	signal?: AbortSignal;
}

interface Answer {
	status: number;
	headers: IncomingMessage["headers"];
	json: Record<string, unknown>;
}

async function readAnswer(response: IncomingMessage): Promise<Answer> {
	let text = "";
	response.setEncoding("utf8");
	for await (const chunk of response) {
		text += chunk;
		if (text.length > MAX_ANSWER) throw new GoogleTrouble("refused", "The answer is too long");
	}
	let json: unknown = null;
	try {
		json = JSON.parse(text);
	} catch {
		// Not every answer has something in it.
	}
	return {
		status: response.statusCode ?? 0,
		headers: response.headers,
		json: json && typeof json === "object" ? (json as Record<string, unknown>) : {},
	};
}

/** Never follows Google to another address. */
async function ask(address: string, question: Question = {}): Promise<Answer> {
	const url = new URL(address);
	if (url.protocol !== "https:" || !HOSTS.includes(url.hostname) || url.port) {
		throw new GoogleTrouble("refused", "Refused to connect to another address");
	}
	const { method = "GET", body, file, signal } = question;
	signal?.throwIfAborted();
	const length = file ? file.size - file.from : Buffer.byteLength(body ?? "");
	const request = https.request(url, {
		method,
		ca: certificates(),
		signal,
		headers: {
			"User-Agent": "ClipKeep",
			...(method === "GET" ? {} : { "Content-Length": length }),
			...question.headers,
		},
	});
	request.setTimeout(PATIENCE_MS, () => request.destroy(new Error("No answer in time")));
	const answered = new Promise<Answer>((resolve, reject) => {
		request.once("error", reject);
		request.once("response", (response) => readAnswer(response).then(resolve, reject));
	});
	try {
		if (file && length > 0) {
			let sent = file.from;
			const sending = pipeline(
				fs.createReadStream(file.path, { start: file.from, end: file.size - 1 }),
				async function* (chunks: AsyncIterable<Buffer>) {
					for await (const chunk of chunks) {
						yield chunk;
						sent += chunk.length;
						file.onProgress(sent);
					}
				},
				request,
			);
			// Google can answer before it has everything, such as when the storage is full.
			sending.catch(() => undefined);
			return await Promise.race([answered, sending.then(() => answered)]);
		}
		request.end(body);
		return await answered;
	} catch (error) {
		answered.catch(() => undefined);
		request.destroy();
		signal?.throwIfAborted();
		if (error instanceof GoogleTrouble) throw error;
		const { code } = error as NodeJS.ErrnoException;
		// The person's file, not the connection.
		if (code === "ENOENT" || code === "EACCES" || code === "EPERM" || code === "EBUSY") throw error;
		throw new GoogleTrouble("later", `Google wasn't reached: ${code ?? "no answer"}`);
	}
}

/** Only the short reason is kept: the rest of an answer can have names and addresses in it. */
function troubleIn({ status, json }: Answer): GoogleTrouble {
	const error = json.error as { errors?: { reason?: unknown }[] } | string | undefined;
	const given = typeof error === "string" ? error : error?.errors?.[0]?.reason;
	const reason = /^\w{1,60}$/.exec(String(given ?? ""))?.[0] ?? "";
	const kind: TroubleKind =
		reason === "invalid_grant" || status === 401
			? "signedOut"
			: reason === "storageQuotaExceeded"
				? "full"
				: status === 404 || status === 410
					? "gone"
					: status >= 500 || status === 429 || status === 408 || /ratelimit/i.test(reason)
						? "later"
						: "refused";
	return new GoogleTrouble(kind, `Google answered ${status} ${reason}`.trim(), status);
}

const isFine = ({ status }: Answer) => status >= 200 && status < 300;

// ---------------------------------------------------------------- signing in

const base64url = (data: Buffer) => data.toString("base64url");
const form = (values: Record<string, string>) => ({
	method: "POST",
	headers: { "Content-Type": "application/x-www-form-urlencoded" },
	body: new URLSearchParams(values).toString(),
});

export interface Access {
	token: string;
	expiresAt: number;
}

function readAccess({ json }: Answer): Access {
	const { access_token: token, expires_in: seconds } = json;
	if (typeof token !== "string" || !token) {
		throw new GoogleTrouble("refused", "Google's answer has no access in it");
	}
	// A minute early, so that it doesn't run out on the way.
	return { token, expiresAt: Date.now() + (Number(seconds) || 0) * 1000 - 60_000 };
}

const isSame = (one: string, other: string) =>
	one.length === other.length && timingSafeEqual(Buffer.from(one), Buffer.from(other));

const escapeHtml = (text: string) =>
	text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
const pageWith = (text: string) =>
	`<!doctype html><html><head><meta charset="utf-8"><title>ClipKeep</title></head><body style="font:18px system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;text-align:center"><p dir="auto">${escapeHtml(text)}</p></body></html>`;

/**
 * Wait on this computer for the browser to come back from Google with a code. Only an answer with
 * our own secret in it counts, so another page or program can't slip in an account of its own.
 */
async function listenForCode(
	state: string,
	texts: { done: string; failed: string },
	signal: AbortSignal,
) {
	let resolve: (code: string) => void = () => undefined;
	let reject: (error: Error) => void = () => undefined;
	const code = new Promise<string>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	// It can fail before anyone waits for it.
	code.catch(() => undefined);
	const server = http.createServer((request, response) => {
		const url = new URL(request.url ?? "/", "http://127.0.0.1");
		const given = url.searchParams;
		const isOurs =
			request.method === "GET" &&
			url.pathname === "/" &&
			isSame(base64url(Buffer.from(given.get("state") ?? "")), base64url(Buffer.from(state)));
		if (!isOurs) {
			response.writeHead(404, { Connection: "close" }).end();
			return;
		}
		const found = given.get("code");
		response.writeHead(200, {
			"Content-Type": "text/html; charset=utf-8",
			"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
			"Cache-Control": "no-store",
			"Referrer-Policy": "no-referrer",
			Connection: "close",
		});
		response.end(pageWith(found ? texts.done : texts.failed));
		if (found) resolve(found);
		else {
			const why = /^\w{1,60}$/.exec(given.get("error") ?? "")?.[0] ?? "no reason";
			const key = why === "access_denied" ? "drive.notAllowed" : "drive.signInFailed";
			reject(new SaidError(key, undefined, `Google didn't sign in: ${why}`));
		}
	});
	const stop = () => {
		clearTimeout(timer);
		signal.removeEventListener("abort", onAbort);
		server.close();
	};
	const onAbort = () => reject(signal.reason);
	const timer = setTimeout(() => reject(new SaidError("drive.signInTooLong")), SIGN_IN_MS);
	signal.addEventListener("abort", onAbort);
	try {
		await new Promise<void>((listening, failed) => {
			server.once("error", failed);
			server.listen(0, "127.0.0.1", listening);
		});
	} catch (error) {
		stop();
		throw error;
	}
	return { code, stop, address: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

export async function signIn(
	client: GoogleClient,
	openBrowser: (address: string) => Promise<void>,
	texts: { done: string; failed: string },
	signal: AbortSignal,
): Promise<{ refreshToken: string; access: Access }> {
	const state = base64url(randomBytes(32));
	const verifier = base64url(randomBytes(48));
	const { code, stop, address } = await listenForCode(state, texts, signal);
	try {
		signal.throwIfAborted();
		await openBrowser(
			`${SIGN_IN}?${new URLSearchParams({
				client_id: client.id,
				redirect_uri: address,
				response_type: "code",
				scope: SCOPE,
				state,
				code_challenge: base64url(createHash("sha256").update(verifier).digest()),
				code_challenge_method: "S256",
				access_type: "offline",
				// Without this, connecting a second time gives no lasting access.
				prompt: "consent select_account",
			})}`,
		);
		const answer = await ask(TOKEN, {
			...form({
				client_id: client.id,
				client_secret: client.secret,
				code: await code,
				code_verifier: verifier,
				grant_type: "authorization_code",
				redirect_uri: address,
			}),
			signal,
		});
		if (!isFine(answer)) {
			throw new SaidError("drive.signInFailed", undefined, troubleIn(answer).message);
		}
		const access = readAccess(answer);
		const { refresh_token: refreshToken, scope } = answer.json;
		// The person can leave the box for Google Drive empty.
		if (!String(scope).split(" ").includes(SCOPE)) throw new SaidError("drive.notAllowed");
		if (typeof refreshToken !== "string" || !refreshToken) {
			throw new SaidError("drive.signInFailed", undefined, "Google gave no lasting access");
		}
		return { refreshToken, access };
	} finally {
		stop();
	}
}

export async function renewAccess(client: GoogleClient, refreshToken: string): Promise<Access> {
	const answer = await ask(
		TOKEN,
		form({
			client_id: client.id,
			client_secret: client.secret,
			refresh_token: refreshToken,
			grant_type: "refresh_token",
		}),
	);
	if (!isFine(answer)) throw troubleIn(answer);
	return readAccess(answer);
}

/** End the access at Google too. It counts as ended when Google doesn't know it any more. */
export async function revoke(refreshToken: string): Promise<void> {
	const answer = await ask(REVOKE, form({ token: refreshToken }));
	if (!isFine(answer) && answer.status !== 400) throw troubleIn(answer);
}

// ---------------------------------------------------------------- Drive

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const asJson = { "Content-Type": "application/json; charset=UTF-8" };

async function askDrive(address: string, token: string, question: Question = {}) {
	const headers = { ...question.headers, ...bearer(token) };
	const answer = await ask(address, { ...question, headers });
	if (!isFine(answer)) throw troubleIn(answer);
	return answer;
}

export async function whoIs(token: string): Promise<string> {
	const { json } = await askDrive(`${DRIVE}/about?fields=user(emailAddress)`, token);
	const { emailAddress } = (json.user ?? {}) as { emailAddress?: unknown };
	return typeof emailAddress === "string" ? emailAddress : "";
}

const idIn = (value: unknown): string | null => {
	const { id } = (value ?? {}) as { id?: unknown };
	return typeof id === "string" && /^[\w-]{5,200}$/.test(id) ? id : null;
};

/** The folder for captures: the one used before, else one made earlier, else a new one. */
export async function findFolder(
	token: string,
	known: string | null,
	signal?: AbortSignal,
): Promise<string> {
	if (known) {
		const there = await askDrive(`${DRIVE}/files/${known}?fields=id,trashed`, token, {
			signal,
		}).catch((error) => {
			if (error instanceof GoogleTrouble && error.kind === "gone") return null;
			throw error;
		});
		if (there && there.json.trashed !== true) return known;
	}
	const query = new URLSearchParams({
		q: `mimeType='${FOLDER_TYPE}' and trashed=false and appProperties has { key='clipkeep' and value='captures' }`,
		fields: "files(id)",
		pageSize: "1",
	});
	const { json } = await askDrive(`${DRIVE}/files?${query}`, token, { signal });
	const earlier = Array.isArray(json.files) ? idIn(json.files[0]) : null;
	if (earlier) return earlier;
	const made = await askDrive(`${DRIVE}/files?fields=id`, token, {
		method: "POST",
		headers: asJson,
		body: JSON.stringify({
			name: "ClipKeep",
			mimeType: FOLDER_TYPE,
			appProperties: { clipkeep: "captures" },
		}),
		signal,
	});
	const id = idIn(made.json);
	if (!id) throw new GoogleTrouble("refused", "Google made no folder");
	return id;
}

/** Ask for a place to send a file to. It works for a week, also after a restart. */
export async function startUpload(
	token: string,
	file: { name: string; type: string; size: number; folder: string },
	signal?: AbortSignal,
): Promise<string> {
	const { headers } = await askDrive(`${UPLOAD}?uploadType=resumable&fields=id`, token, {
		method: "POST",
		headers: {
			...asJson,
			"X-Upload-Content-Type": file.type,
			"X-Upload-Content-Length": file.size,
		},
		body: JSON.stringify({ name: file.name, parents: [file.folder] }),
		signal,
	});
	const session = String(headers.location ?? "");
	if (!isSession(session)) throw new GoogleTrouble("refused", "Google gave no place to upload to");
	return session;
}

export const isSession = (address: unknown): address is string =>
	typeof address === "string" && address.startsWith(`${UPLOAD}?`);

/** Google has all of it, and this is its name there. Or it has the first so many bytes. */
type Progress = { id: string } | { received: number };

function readProgress(answer: Answer): Progress {
	if (answer.status === 308) {
		const last = /^bytes=0-(\d+)$/.exec(String(answer.headers.range))?.[1];
		return { received: last === undefined ? 0 : Number(last) + 1 };
	}
	if (!isFine(answer)) throw troubleIn(answer);
	const id = idIn(answer.json);
	if (!id) throw new GoogleTrouble("refused", "Google didn't say where the file is");
	return { id };
}

export async function askProgress(session: string, size: number, signal?: AbortSignal) {
	const headers = { "Content-Range": `bytes */${size}` };
	return readProgress(await ask(session, { method: "PUT", headers, signal }));
}

/** Send a file from this byte to its end. */
export async function sendFile(
	session: string,
	file: { path: string; size: number; from: number; onProgress: (sent: number) => void },
	signal?: AbortSignal,
): Promise<Progress> {
	const { size, from } = file;
	const headers: Record<string, string> =
		size > 0 ? { "Content-Range": `bytes ${from}-${size - 1}/${size}` } : {};
	return readProgress(await ask(session, { method: "PUT", headers, file, signal }));
}

/** Tell Google that the rest isn't coming. */
export async function dropUpload(session: string): Promise<void> {
	await ask(session, { method: "DELETE" });
}

/** Where a file opens in the browser. Made here, so an answer can't send anyone elsewhere. */
export const linkTo = (id: string) => `https://drive.google.com/file/d/${id}/view`;
