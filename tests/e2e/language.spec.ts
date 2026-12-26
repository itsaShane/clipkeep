import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { endApp, launchApp, libraryIn, makeClip, makeHome, windowOf } from "./launch";

/** The chosen language is for every window, at once. */

const LOCALES = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../src/i18n/locales");
const OTHERS = fs.readdirSync(LOCALES).filter((locale) => locale !== "en");

/** All texts of a language, by file and key. */
function textsOf(locale: string) {
	const found = new Map<string, string>();
	const walk = (value: unknown, key: string) => {
		if (typeof value === "string") found.set(key, value);
		else for (const [name, part] of Object.entries(value ?? {})) walk(part, `${key}.${name}`);
	};
	for (const file of fs.readdirSync(path.join(LOCALES, locale))) {
		walk(JSON.parse(fs.readFileSync(path.join(LOCALES, locale, file), "utf8")), file.slice(0, -5));
	}
	return found;
}
const asPattern = (text: string) =>
	text
		.split(/\{\{\w+\}\}/)
		.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
		.join(".+");

/** Recognises an English text that this language has its own words for. */
function englishFinder(locale: string) {
	const own = textsOf(locale);
	// Languages are listed by their own names.
	const words = new Set([...own.values(), "English"]);
	const left = [...textsOf("en")]
		.filter(([key, text]) => own.get(key) !== text && !words.has(text))
		.filter(([, text]) => text.replace(/\{\{\w+\}\}/g, "").trim().length > 2)
		.map(([, text]) => asPattern(text));
	const pattern = new RegExp(`^(?:${left.join("|")})$`, "s");
	// A key that has no text is shown as it is.
	return (text: string) => pattern.test(text) || /^[a-z]+(\.[a-zA-Z]+)+$/.test(text);
}

/** Everything a window says, in view or in a hint. */
const saidIn = (page: Page) =>
	page.evaluate(() => {
		const said = new Set<string>();
		for (const element of document.querySelectorAll("body, body *")) {
			if (["SCRIPT", "STYLE", "NOSCRIPT"].includes(element.tagName)) continue;
			for (const name of ["title", "aria-label", "placeholder", "alt"]) {
				said.add(element.getAttribute(name) ?? "");
			}
			for (const node of element.childNodes) {
				if (node.nodeType === Node.TEXT_NODE) said.add(node.textContent ?? "");
			}
			if (element.childElementCount === 0) said.add(element.textContent ?? "");
		}
		return [...said].map((text) => text.trim()).filter(Boolean);
	});

let home: string;
let app: ElectronApplication;
let hud: Page;
let library: Page;

const choose = (locale: string) => library.getByTestId("language").selectOption(locale);
const titleOf = (type: string) =>
	app.evaluate(
		({ BrowserWindow }, name) =>
			BrowserWindow.getAllWindows()
				.find((win) => win.webContents.getURL().includes(`windowType=${name}`))
				?.getTitle(),
		type,
	);
async function isAll(locale: string, page: Page, name: string) {
	if (process.env.SHOTS) {
		await page.screenshot({ path: `${process.env.SHOTS}/${locale}-${name}.png` });
		fs.writeFileSync(`${process.env.SHOTS}/${locale}-${name}.txt`, (await saidIn(page)).join("\n"));
	}
	expect
		.soft((await saidIn(page)).filter(englishFinder(locale)), `${name} in ${locale}`)
		.toEqual([]);
}

test.beforeEach(async () => {
	home = makeHome();
	fs.mkdirSync(libraryIn(home), { recursive: true });
	({ app, hud } = await launchApp(home));
	await hud.getByTestId("launch-settings-button").click();
	library = await windowOf(app, "library");
});
test.afterEach(() => endApp(app, home));

test("every language reaches the library, the settings, the bar and the menus", async () => {
	test.setTimeout(90_000);
	for (const locale of OTHERS) {
		const own = textsOf(locale);
		await choose(locale);
		await expect(library.getByText(own.get("clipkeep.settings.about") ?? "")).toBeVisible();
		await expect.poll(() => titleOf("library")).toBe(own.get("clipkeep.library.windowTitle"));
		await isAll(locale, library, "settings");
		await library.getByTestId("library-tab-all").click();
		await isAll(locale, library, "library");
		await expect(hud.getByTestId("launch-library-button")).toHaveAttribute(
			"aria-label",
			own.get("clipkeep.library.title") ?? "",
		);
		await isAll(locale, hud, "bar");
		await library.getByTestId("library-settings-tab").click();
	}
	const label = await app.evaluate(({ Menu }) =>
		Menu.getApplicationMenu()?.items.map((i) => i.label),
	);
	expect(label).toContain(textsOf(OTHERS.at(-1) ?? "").get("common.actions.edit"));
});

test("the next start is in that language from its first moment, and the log in English", async () => {
	const own = textsOf("es");
	await choose("es");
	await expect.poll(() => titleOf("library")).toBe(own.get("clipkeep.library.windowTitle"));
	await app.evaluate(({ app: a }) => a.exit(0)).catch(() => undefined);
	let userData: string;
	({ app, hud, userData } = await launchApp(home));
	const log = () => {
		const folder = path.join(userData, "logs");
		return fs
			.readdirSync(folder)
			.map((name) => fs.readFileSync(path.join(folder, name), "utf8"))
			.join("\n");
	};
	await expect(hud.getByTestId("launch-library-button")).toBeVisible();
	// The windows had nothing new to tell the second time.
	expect(log().match(/The language is es/g)).toHaveLength(1);
	const menu = await app.evaluate(({ Menu }) =>
		Menu.getApplicationMenu()?.items.map((item) => item.label),
	);
	expect(menu).toContain(own.get("common.actions.edit"));

	const { error } = await hud.evaluate(() => window.clipkeep.trashItem("/etc/hostname"));
	expect(error).toBe(own.get("clipkeep.capture.notOurs"));
	await expect.poll(log).toContain("failed: Not a ClipKeep file");
});

test("a window that is open follows, and so does one that opens later", async () => {
	test.setTimeout(120_000);
	const picture = path.join(libraryIn(home), "shot.png");
	const source = "color=c=red:s=400x300";
	execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", source, "-frames:v", "1", picture]);
	const clip = makeClip(home, path.relative(home, path.join(libraryIn(home), "holiday.mp4")));

	await library.reload();

	await hud.evaluate((target) => window.clipkeep.editItem(target), picture);
	const annotator = await windowOf(app, "annotate");
	await expect(annotator.getByTestId("annotate-canvas")).toBeVisible();
	await hud.evaluate((target) => window.clipkeep.editItem(target), clip);
	const editor = await windowOf(app, "editor");
	await expect(editor.getByText("Loading video...")).not.toBeVisible({ timeout: 15_000 });
	await expect(editor.locator("canvas").first()).toBeVisible();
	await editor.waitForTimeout(1200);
	expect(await titleOf("editor")).toBe("ClipKeep editor");

	const chosen = (process.env.LANGUAGES ?? "es,ar").split(",");
	for (const locale of chosen) {
		const own = textsOf(locale);
		await choose(locale);
		await expect.poll(() => titleOf("editor")).toBe(own.get("clipkeep.editor.windowTitle"));
		await isAll(locale, annotator, "annotator");
		await isAll(locale, editor, "editor");
		await editor.keyboard.press("b");
		await expect(editor.getByTestId("blur-follow")).toBeVisible();
		await isAll(locale, editor, "blur");
		await editor.getByTestId("panel-back").click();
		await editor.waitForTimeout(300);
		await editor.keyboard.press("a");
		await expect(editor.locator("#annotation-pinned")).toBeVisible();
		await isAll(locale, editor, "annotation");
		await editor.getByTestId("panel-back").click();
		await editor.getByTestId("testId-export-panel-button").click();
		await isAll(locale, editor, "export");
		await editor.getByTestId("testId-gif-format-button").click();
		await isAll(locale, editor, "gif");
		await library.getByTestId("library-tab-all").click();
		await expect(library.getByTestId("library-item")).toHaveCount(2);
		await isAll(locale, library, "captures");
		await library.getByTestId("library-settings-tab").click();
	}

	const last = chosen.at(-1) ?? "";
	const own = textsOf(last);
	void hud.evaluate(() => window.clipkeep.captureArea("screenshot")).catch(() => undefined);
	const overlay = await windowOf(app, "area-overlay");
	await expect(overlay.getByText(own.get("clipkeep.area.capture") ?? "")).toBeVisible();
	await isAll(last, overlay, "area");
	await overlay.mouse.click(300, 300).catch(() => undefined);
	const popup = await windowOf(app, "saved-popup");
	await expect(popup.getByText(own.get("clipkeep.popup.savedCopied") ?? "")).toBeVisible();
	await isAll(last, popup, "popup");
});
