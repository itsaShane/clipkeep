import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { endApp, isOpen, launchApp, libraryIn, makeClip, makeHome, windowOf } from "./launch";

/** The app's windows open and save only what the person chose, whatever a project file asks for. */

let app: ElectronApplication;
let hud: Page;
let home: string;

test.beforeEach(async () => {
	home = makeHome();
	({ app, hud } = await launchApp(home));
});
test.afterEach(async () => {
	await endApp(app, home);
});

const openEditor = async () => {
	await hud.evaluate(() => window.electronAPI.switchToEditor()).catch(() => undefined);
	const editor = await windowOf(app, "editor");
	await expect(editor.getByRole("button", { name: "Load Project" }).first()).toBeVisible();
	return editor;
};
/** Answers the file picker with a project, and questions with one of their buttons. */
const loadProject = async (editor: Page, contents: object, answer = 1) => {
	const file = path.join(home, "Downloads", "from someone.openscreen");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify({ version: 2, editor: {}, ...contents }));
	await app.evaluate(
		({ dialog }, given) => {
			dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [given.file] });
			dialog.showMessageBox = (async (...args: unknown[]) => {
				Object.assign(globalThis, { asked: (args.at(-1) as { message: string }).message });
				return { response: given.answer, checkboxChecked: false };
			}) as never;
		},
		{ file, answer },
	);
	await editor.getByRole("button", { name: "Load Project" }).first().click();
};
const asked = () => app.evaluate(() => (globalThis as { asked?: string }).asked);
const requestsFrom = (page: Page) => {
	const requests: string[] = [];
	page.on("request", (request) => requests.push(request.url()));
	return () => requests.filter((address) => !/^(file:\/\/\/|blob:|data:)/.test(address));
};

test("a window can't be sent to another page, or do what another window is for", async () => {
	const page = path.join(home, "page.html");
	fs.writeFileSync(page, "<h1>Another page</h1>");
	const secret = path.join(home, "private.mp4");
	fs.writeFileSync(secret, "private");
	await hud.evaluate(() => window.clipkeep.openLibrary());
	const library = await windowOf(app, "library");
	const before = library.url();
	const answers = await library.evaluate(
		async ({ address, file }) => {
			const outcome = (work: Promise<unknown>) =>
				work.then(
					() => "answered",
					(error: Error) => error.message,
				);
			location.href = address;
			window.open(address);
			await new Promise((resolve) => setTimeout(resolve, 1000));
			return [
				await outcome(window.electronAPI.readBinaryFile(file)),
				await outcome(window.electronAPI.writeExportToPath(new ArrayBuffer(4), file)),
				await outcome(fetch(address)),
				await outcome(fetch("https://example.com")),
			];
		},
		{ address: pathToFileURL(page).href, file: secret },
	);
	expect(library.url()).toBe(before);
	expect(app.windows().some((one) => one.url().includes("page.html"))).toBe(false);
	expect(answers.slice(0, 2).every((text) => text.includes("This window can't ask for that"))).toBe(
		true,
	);
	expect(answers.slice(2)).toEqual(["Failed to fetch", "Failed to fetch"]);
	expect(fs.readFileSync(secret, "utf8")).toBe("private");
});

test("a window can't turn into another kind", async () => {
	await hud.evaluate(() => window.clipkeep.openLibrary());
	const library = await windowOf(app, "library");
	const settings = () =>
		library.evaluate(() =>
			window.clipkeep.updateSettings({}).then(
				() => "answered",
				(error: Error) => error.message,
			),
		);
	await library.reload();
	expect(await settings()).toBe("answered");
	const reloaded = library.waitForEvent("load");
	await library.evaluate(() => {
		history.pushState({}, "", "?windowType=editor");
		location.reload();
	});
	await reloaded;
	const refused = "This window can't ask for that";
	expect(
		await library.evaluate(() =>
			window.electronAPI.readBinaryFile("/clip.mp4").catch((error: Error) => error.message),
		),
	).toContain(refused);
	expect(await settings()).toContain(refused);
});

test("the editor reads and writes only what was chosen", async () => {
	const editor = await openEditor();
	const secret = path.join(home, "private.mp4");
	fs.writeFileSync(secret, "private");
	const results = await editor.evaluate(
		async (file) => [
			(await window.electronAPI.readBinaryFile(file)).success,
			(await window.electronAPI.writeExportToPath(new ArrayBuffer(4), file)).success,
		],
		secret,
	);
	expect(results).toEqual([false, false]);
	expect(fs.readFileSync(secret, "utf8")).toBe("private");
});

test("a project brings its own colours and pictures, but fetches nothing", async () => {
	const video = makeClip(home, "Videos/ClipKeep/clip.mp4");
	const editor = await openEditor();
	const requests = requestsFrom(editor);
	const wallpaper = "linear-gradient(red, red), url(https://example.com/a.png)";
	const annotationRegions = [
		{ id: "a", type: "image", startMs: 0, endMs: 2000, content: "https://example.com/b.png" },
	];
	await loadProject(editor, {
		media: { screenVideoPath: video },
		editor: { wallpaper, annotationRegions },
	});
	await expect(editor.locator("canvas").first()).toBeVisible();
	await editor.waitForTimeout(1500);
	expect(requests()).toEqual([]);
	expect(await editor.locator("body").innerHTML()).not.toContain("example.com");
	expect(await asked()).toBeUndefined();
});

test("a project with a video from elsewhere asks first", async () => {
	const video = makeClip(home, "elsewhere/clip.mp4");
	const media = { screenVideoPath: video };
	const editor = await openEditor();
	await loadProject(editor, { media }, 1);
	await expect.poll(asked).toBe("Open a video from another folder?");
	await editor.waitForTimeout(500);
	expect(await editor.locator("video").count()).toBe(0);
	await loadProject(editor, { media }, 0);
	await expect(editor.locator("canvas").first()).toBeVisible();
});

test("a project can't name a video on another computer", async () => {
	const editor = await openEditor();
	const requests = requestsFrom(editor);
	for (const screenVideoPath of ["//server/share/clip.mp4", "file://server/share/clip.mp4"]) {
		await app.evaluate(() => Object.assign(globalThis, { asked: undefined }));
		await loadProject(editor, { media: { screenVideoPath } }, 0);
		await expect.poll(asked, screenVideoPath).toBeTruthy();
		expect(await asked()).not.toBe("Open a video from another folder?");
		await editor.waitForTimeout(300);
		expect(await editor.locator("video").count()).toBe(0);
	}
	expect(requests()).toEqual([]);
	expect(isOpen(app, "editor")).toBe(true);
	expect(fs.existsSync(libraryIn(home))).toBe(true);
});
