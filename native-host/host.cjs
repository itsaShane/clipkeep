// The go-between for the browser extension. The browser starts it with each button press, it
// passes one request to ClipKeep over a local pipe, and exits. It runs on the installed app's own
// Electron, so nothing else has to be installed, and it can only ask for the actions below.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const CAPTURES = ["screenshotArea", "screenshotScreen", "recordArea", "recordScreen"];
const ACTIONS = [...CAPTURES, "stop", "status"];
const START_TIMEOUT_MS = 25_000;
const RESTART_AFTER_MS = 12_000;
const MAX_MESSAGE_BYTES = 1024;

function dataDir() {
	if (process.env.CLIPKEEP_DATA_DIR) return process.env.CLIPKEEP_DATA_DIR;
	if (process.platform === "win32") {
		return path.join(
			process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"),
			"ClipKeep",
		);
	}
	if (process.platform === "darwin") {
		return path.join(os.homedir(), "Library", "Application Support", "ClipKeep");
	}
	return path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "ClipKeep");
}

/** The browser sends the length as four bytes, then that much JSON. */
function readRequest() {
	return new Promise((resolve, reject) => {
		let data = Buffer.alloc(0);
		process.stdin.on("data", (chunk) => {
			data = Buffer.concat([data, chunk]);
			if (data.length < 4) return;
			const length = data.readUInt32LE(0);
			if (length > MAX_MESSAGE_BYTES) return reject(new Error("The request is too long"));
			if (data.length < 4 + length) return;
			try {
				resolve(JSON.parse(data.subarray(4, 4 + length).toString("utf8")));
			} catch (error) {
				reject(error);
			}
		});
		process.stdin.on("end", () => reject(new Error("There was no request")));
		process.stdin.on("error", reject);
	});
}

function writeReply(reply) {
	const body = Buffer.from(JSON.stringify(reply));
	const length = Buffer.alloc(4);
	length.writeUInt32LE(body.length, 0);
	process.stdout.write(Buffer.concat([length, body]), () => process.exit(0));
}

/** Resolves to null when ClipKeep isn't running, and only then, so nothing is ever asked twice. */
function ask(request) {
	return new Promise((resolve, reject) => {
		let bridge;
		try {
			bridge = JSON.parse(fs.readFileSync(path.join(dataDir(), "bridge.json"), "utf8"));
		} catch {
			resolve(null);
			return;
		}
		let connected = false;
		let answer = "";
		const socket = net.connect(bridge.address);
		socket.setEncoding("utf8");
		socket.setTimeout(8000, () => socket.destroy(new Error("ClipKeep didn't answer")));
		socket.on("connect", () => {
			connected = true;
			socket.write(`${JSON.stringify({ ...request, token: bridge.token })}\n`);
		});
		socket.on("data", (chunk) => {
			answer += chunk;
		});
		socket.on("error", (error) => (connected ? reject(error) : resolve(null)));
		socket.on("end", () => {
			try {
				resolve(JSON.parse(answer));
			} catch {
				reject(new Error("ClipKeep didn't answer"));
			}
		});
	});
}

function startClipKeep() {
	const env = { ...process.env };
	delete env.ELECTRON_RUN_AS_NODE;
	const app = process.execPath;
	const bundle = app.match(/^(.*\.app)\/Contents\/MacOS\//)?.[1];
	// On a Mac the app has to be opened by the system. Started from here, macOS would look at the
	// browser's screen recording permission instead of ClipKeep's.
	const [command, args] =
		process.platform === "darwin" && bundle
			? ["/usr/bin/open", [bundle]]
			: [app, process.env.CLIPKEEP_APP_ARGS ? JSON.parse(process.env.CLIPKEEP_APP_ARGS) : []];
	const child = spawn(command, args, {
		cwd: os.homedir(),
		detached: true,
		env,
		stdio: "ignore",
	});
	child.on("error", () => undefined);
	child.unref();
}

async function handle({ action, version }) {
	if (!ACTIONS.includes(action)) throw new Error("ClipKeep doesn't know that button");
	const request = { action, version: String(version ?? "").slice(0, 32) };
	const reply = await ask(request);
	if (reply) return reply;
	if (!CAPTURES.includes(action)) return { success: true, state: "closed" };
	const started = Date.now();
	let starts = 0;
	while (Date.now() - started < START_TIMEOUT_MS) {
		// Try again now and then: a copy that was just closing sends the first one away.
		if (Date.now() - started >= starts * RESTART_AFTER_MS) {
			startClipKeep();
			starts++;
		}
		await new Promise((resolve) => setTimeout(resolve, 250));
		const later = await ask(request);
		if (later) return later;
	}
	throw new Error("ClipKeep didn't start. Open it yourself, then try again.");
}

readRequest()
	.then((request) => handle(request ?? {}))
	.catch((error) => ({ success: false, error: error.message }))
	.then(writeReply);
