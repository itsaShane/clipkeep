import fs from "node:fs";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import electron from "vite-plugin-electron/simple";

/**
 * What the app's page may load: its own code, and pictures and videos from this computer, which
 * electron/clipkeep/guard.ts looks at one by one. The development server needs more than this.
 */
const CONTENT_POLICY = [
	"default-src 'none'",
	"script-src 'self' 'wasm-unsafe-eval'",
	"worker-src 'self' blob:",
	"style-src 'self' 'unsafe-inline'",
	"font-src 'self' data:",
	"img-src 'self' file: data: blob:",
	"media-src 'self' file: data: blob:",
	"connect-src 'self' file: data: blob:",
	"base-uri 'none'",
	"form-action 'none'",
].join("; ");

const contentPolicy: Plugin = {
	name: "content-policy",
	apply: "build",
	transformIndexHtml: () => [
		{
			tag: "meta",
			attrs: { "http-equiv": "Content-Security-Policy", content: CONTENT_POLICY },
			injectTo: "head-prepend",
		},
	],
};

/**
 * web-demuxer carries its worker as text and starts it from a blob address, which makes it follow
 * the page's policy. It makes functions out of text, so it gets a file of its own instead, and the
 * page itself can do without that.
 */
const demuxerWorkerFile: Plugin = {
	name: "demuxer-worker-file",
	apply: "build",
	transform(code, id) {
		if (!id.includes("web-demuxer/dist/web-demuxer.js")) return;
		const text = /\bt = "([\w+/=]{1000,})"/.exec(code);
		const start = "(window.URL || window.webkitURL).createObjectURL(s)";
		if (!text || !code.includes(start)) throw new Error("web-demuxer has changed");
		const file = this.emitFile({
			type: "asset",
			name: "web-demuxer.worker.js",
			source: Buffer.from(text[1], "base64").toString(),
		});
		return {
			code: code.replace(text[1], "").replace(start, `import.meta.ROLLUP_FILE_URL_${file}`),
			map: null,
		};
	},
};

/**
 * What Google knows ClipKeep by, from the file it gives for a "Desktop app". A build is only told
 * where that file is, in CLIPKEEP_GOOGLE_CLIENT. Without it, the app has no Google Drive in it.
 */
function googleClient(): { id: string; secret: string } | null {
	const file = process.env.CLIPKEEP_GOOGLE_CLIENT;
	if (!file) return null;
	const { client_id: id, client_secret: secret } =
		JSON.parse(fs.readFileSync(file, "utf-8")).installed ?? {};
	if (!id || !secret) throw new Error("CLIPKEEP_GOOGLE_CLIENT isn't the file of a desktop app");
	return { id, secret };
}

// https://vitejs.dev/config/
export default defineConfig({
	plugins: [
		react(),
		contentPolicy,
		demuxerWorkerFile,
		electron({
			main: {
				entry: "electron/main.ts",
				onstart({ startup }) {
					const env = { ...process.env };
					delete env.ELECTRON_RUN_AS_NODE;
					return startup(["."], { env });
				},
				vite: {
					build: { sourcemap: "hidden" },
					define: { __GOOGLE_CLIENT__: JSON.stringify(googleClient()) },
				},
			},
			preload: {
				input: path.join(__dirname, "electron/preload.ts"),
			},
			renderer: process.env.NODE_ENV === "test" ? undefined : {},
		}),
	],
	resolve: {
		alias: {
			"@": path.resolve(__dirname, "src"),
			// @xenova/transformers: env.js statically imports fs/path/url; onnx.js imports
			// onnxruntime-node (must not be bundled in the renderer — it requires fs).
			fs: path.resolve(__dirname, "src/lib/vite-stubs/empty-node-module.ts"),
			path: path.resolve(__dirname, "src/lib/vite-stubs/empty-node-module.ts"),
			url: path.resolve(__dirname, "src/lib/vite-stubs/empty-node-module.ts"),
			"onnxruntime-node": path.resolve(__dirname, "src/lib/vite-stubs/onnxruntime-node-stub.ts"), // re-exports web ORT
		},
	},
	optimizeDeps: {
		exclude: ["@xenova/transformers"],
	},
	// The captioning worker dynamically imports @xenova/transformers, which makes the
	// worker bundle code-split — unsupported by the default "iife" worker format.
	worker: {
		format: "es",
	},
	build: {
		target: "esnext",
		minify: "terser",
		// Turns the positions in a logged error back into source lines. Not shipped with the app.
		sourcemap: "hidden",
		terserOptions: {
			compress: {
				// Warnings and errors stay in: the problem log is made from them.
				drop_debugger: true,
				pure_funcs: ["console.log", "console.debug"],
			},
		},
		rollupOptions: {
			output: {
				manualChunks(id) {
					if (id.includes("pixi.js") || id.includes("pixi-filters") || id.includes("@pixi/"))
						return "pixi";
					if (id.includes("react-dom") || id.includes("/react/")) return "react-vendor";
					if (
						id.includes("mediabunny") ||
						id.includes("mp4box") ||
						id.includes("fix-webm-duration")
					)
						return "video-processing";
				},
			},
		},
		chunkSizeWarningLimit: 1000,
	},
});
