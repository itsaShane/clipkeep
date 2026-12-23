// electron-builder beforePack hook: ensure the auto-caption assets (Whisper model + ORT wasm) exist
// before packaging, so the `caption-assets` extraResources entry has something to copy. Runs on
// every package invocation (local `npm run build:*` and CI's bare `electron-builder`). The fetch
// script is idempotent, so it's a no-op once the assets are present. The same goes for Koffi, which
// electron/clipkeep/windowsApi.ts needs on Windows.

const { execFileSync } = require("node:child_process");
const path = require("node:path");

exports.default = async function beforePack() {
	for (const script of ["fetch-caption-model.mjs", "fetch-koffi.mjs"]) {
		execFileSync("node", [path.join(__dirname, script)], {
			stdio: "inherit",
			cwd: path.join(__dirname, ".."),
		});
	}
};
