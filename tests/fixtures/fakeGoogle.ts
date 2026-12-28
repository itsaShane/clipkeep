import http from "node:http";
import type { AddressInfo } from "node:net";

const SCOPE = "https://www.googleapis.com/auth/drive.file";

/**
 * Stands in for Google's sign-in and Drive. Requests arrive as /<host>/<path>. It keeps what is
 * uploaded, and can be told to misbehave.
 */
export async function startFakeGoogle() {
	const files = new Map<string, { name: string; parent: string; data: Buffer; type: string }>();
	const sessions = new Map<
		string,
		{ name: string; parent: string; size: number; type: string; parts: Buffer[] }
	>();
	const folders: string[] = [];
	const google = {
		files,
		sessions,
		folders,
		asked: [] as string[],
		tokens: [] as URLSearchParams[],
		revoked: [] as string[],
		scope: SCOPE,
		email: "someone@example.com",
		/** Cut the connection once, after this many bytes of a file. */
		cutAfter: null as number | null,
		/** Answer the next request to an address with this in it like so. */
		refuse: [] as { at: string; status: number; reason: string }[],
		/** Wait this long before taking a file. */
		slowMs: 0,
		offline: false,
		port: 0,
		stop: () => {
			server.closeAllConnections();
			server.close();
		},
	};
	let made = 0;
	const nextId = (kind: string) => `${kind}-${String(++made).padStart(5, "0")}`;

	const server = http.createServer(async (request, response) => {
		if (google.offline) {
			request.socket.destroy();
			return;
		}
		const url = new URL(String(request.url), "http://fake");
		const what = `${request.method} ${url.pathname}`;
		google.asked.push(what);
		const answer = (status: number, body?: object, headers: Record<string, string> = {}) => {
			response.writeHead(status, { "Content-Type": "application/json", ...headers });
			response.end(body ? JSON.stringify(body) : "");
		};
		const refusal = google.refuse.findIndex(({ at }) => what.includes(at));
		if (refusal >= 0) {
			const [{ status, reason }] = google.refuse.splice(refusal, 1);
			request.resume();
			const isToken = what.includes("/token");
			answer(status, { error: isToken ? reason : { errors: [{ reason: reason || undefined }] } });
			return;
		}

		const session = sessions.get(url.searchParams.get("upload_id") ?? "");
		if (request.method === "PUT") {
			if (!session) {
				request.resume();
				answer(404);
				return;
			}
			const range = String(request.headers["content-range"]);
			const has = () => session.parts.reduce((sum, part) => sum + part.length, 0);
			if (!range.startsWith("bytes */")) {
				if (Number(/^bytes (\d+)-/.exec(range)?.[1]) !== has()) {
					request.resume();
					answer(400);
					return;
				}
				if (google.slowMs) await new Promise((resolve) => setTimeout(resolve, google.slowMs));
				try {
					for await (const chunk of request) {
						if (google.cutAfter !== null && has() + chunk.length > google.cutAfter) {
							session.parts.push(chunk.subarray(0, google.cutAfter - has()));
							google.cutAfter = null;
							request.socket.destroy();
							return;
						}
						session.parts.push(chunk);
					}
				} catch {
					return;
				}
			}
			if (has() < session.size) {
				answer(308, undefined, has() ? { Range: `bytes=0-${has() - 1}` } : {});
				return;
			}
			const id = nextId("file");
			const { name, parent, type } = session;
			files.set(id, { name, parent, type, data: Buffer.concat(session.parts) });
			answer(200, { id });
			return;
		}

		let body = "";
		for await (const chunk of request) body += chunk;
		if (what === "POST /oauth2.googleapis.com/token") {
			google.tokens.push(new URLSearchParams(body));
			answer(200, {
				access_token: nextId("access"),
				expires_in: 3600,
				scope: google.scope,
				...(body.includes("authorization_code") ? { refresh_token: "the-refresh-token" } : {}),
			});
		} else if (what === "POST /oauth2.googleapis.com/revoke") {
			google.revoked.push(String(new URLSearchParams(body).get("token")));
			answer(200, {});
		} else if (!String(request.headers.authorization).startsWith("Bearer access-")) {
			answer(request.method === "DELETE" ? 499 : 401);
		} else if (what === "GET /www.googleapis.com/drive/v3/about") {
			answer(200, { user: { emailAddress: google.email } });
		} else if (what === "GET /www.googleapis.com/drive/v3/files") {
			answer(200, { files: folders.slice(0, 1).map((id) => ({ id })) });
		} else if (what === "POST /www.googleapis.com/drive/v3/files") {
			folders.push(nextId("folder"));
			answer(200, { id: folders.at(-1) });
		} else if (what.startsWith("GET /www.googleapis.com/drive/v3/files/")) {
			const id = String(url.pathname.split("/").pop());
			answer(folders.includes(id) ? 200 : 404, { id, trashed: false });
		} else if (what === "POST /www.googleapis.com/upload/drive/v3/files") {
			const id = nextId("upload");
			const { name, parents } = JSON.parse(body);
			sessions.set(id, {
				name,
				parent: parents[0],
				size: Number(request.headers["x-upload-content-length"]),
				type: String(request.headers["x-upload-content-type"]),
				parts: [],
			});
			const place = "https://www.googleapis.com/upload/drive/v3/files";
			answer(200, undefined, { Location: `${place}?uploadType=resumable&upload_id=${id}` });
		} else {
			answer(404);
		}
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	google.port = (server.address() as AddressInfo).port;
	return google;
}

export type FakeGoogle = Awaited<ReturnType<typeof startFakeGoogle>>;
