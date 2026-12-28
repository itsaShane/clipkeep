/**
 * Loaded into the app before anything else, by the tests of Google Drive. It stands in for the
 * browser and for the system's password store, and sends what is meant for Google to the stand-in
 * on this computer (see fakeGoogle.ts).
 */
const { safeStorage, shell } = require("electron");
const http = require("node:http");
const https = require("node:https");

const port = process.env.FAKE_GOOGLE_PORT;
https.request = (url, options) =>
	http.request(`http://127.0.0.1:${port}/${url.host}${url.pathname}${url.search}`, options);
require("node:module").syncBuiltinESMExports();

const turn = (data) => Buffer.from(data.map((byte) => byte ^ 0x5a));
safeStorage.getSelectedStorageBackend = () => "gnome_libsecret";
safeStorage.isAsyncEncryptionAvailable = async () => true;
safeStorage.encryptStringAsync = async (text) => turn(Buffer.from(text));
safeStorage.decryptStringAsync = async (data) => ({ result: turn(data).toString() });

globalThis.opened = [];
shell.openExternal = async (address) => {
	globalThis.opened.push(address);
	const asked = new URL(address).searchParams;
	const back = asked.get("redirect_uri");
	if (back) await fetch(`${back}/?code=a-code&state=${asked.get("state")}`);
};
