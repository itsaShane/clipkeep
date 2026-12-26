import fs from "node:fs";
import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { endApp, launchApp, libraryIn, makeClip, makeHome, makePicture, windowOf } from "./launch";

let app: ElectronApplication;
let home: string;
let library: Page;

const daysOld = (file: string, days: number) => {
	const at = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
	fs.utimesSync(file, at, at);
	return file;
};
const name = (kind: string, number: number, extra = "") =>
	`${kind} 2026-01-0${number} at 10.00.00${extra}`;
const picture = (file: string, days: number) => daysOld(makePicture(home, `${file}.png`), days);
const recording = (file: string, days: number) =>
	daysOld(makeClip(home, path.join("Videos", "ClipKeep", `${file}.mp4`), 1), days);
const left = () =>
	fs
		.readdirSync(libraryIn(home))
		.filter((file) => /\.(png|jpg|mp4|webm)$/.test(file))
		.map((file) => path.parse(file).name)
		.sort();

/** Answer the next questions, and remember what they said. */
const answer = (response: number) =>
	app.evaluate(({ dialog }, choice) => {
		const asked: string[] = [];
		(globalThis as { asked?: string[] }).asked = asked;
		dialog.showMessageBox = (async (options: Electron.MessageBoxOptions) => {
			asked.push(`${options.message} ${options.detail}`);
			return { response: choice, checkboxChecked: false };
		}) as unknown as typeof dialog.showMessageBox;
	}, response);
const asked = () => app.evaluate(() => (globalThis as { asked?: string[] }).asked ?? []);

async function start() {
	const started = await launchApp(home);
	app = started.app;
	await started.hud.getByTestId("launch-library-button").click();
	library = await windowOf(app, "library");
	await library.getByTestId("library-settings-tab").click();
	return started;
}

test.beforeEach(() => {
	home = makeHome();
});
test.afterEach(() => endApp(app, home));

test("only old captures that ClipKeep named go, after a question", async () => {
	picture(name("Screenshot", 1), 40);
	picture(name("Screenshot", 2, " (2)"), 31);
	picture(name("Screenshot", 3), 29);
	picture("Holiday", 400);
	picture("Screenshot of the invoice", 400);
	recording(name("Recording", 4), 400);
	await start();
	const choice = library.getByLabel("Remove screenshots");
	await expect(choice).toHaveValue("0");

	await answer(1);
	await choice.selectOption("30");
	await expect.poll(asked).toHaveLength(1);
	expect((await asked())[0]).toContain("recordings: 0, screenshots: 2");
	await expect(choice).toHaveValue("0");
	expect(left()).toHaveLength(6);

	await answer(0);
	await choice.selectOption("30");
	await expect
		.poll(left)
		.toEqual(["Holiday", name("Recording", 4), name("Screenshot", 3), "Screenshot of the invoice"]);
	await expect(choice).toHaveValue("30");
	expect(await asked()).toHaveLength(1);
});

test("pinned, renamed and used recordings stay, and the webcam video goes along", async () => {
	const old = recording(name("Recording", 1), 100);
	recording(name("Recording", 2), 100);
	recording(name("Recording", 3), 100);
	const used = recording(name("Recording", 4), 100);
	fs.writeFileSync(
		path.join(libraryIn(home), "work.openscreen"),
		JSON.stringify({ media: { screenVideoPath: used } }),
	);
	const { userData } = await start();
	// Give the first one a webcam video, in the place where the app keeps those.
	const work = path.join(userData, "recordings");
	const session = path.join(work, `${path.parse(old).name}.session.json`);
	const webcam = path.join(work, "recording-1-webcam.webm");
	fs.mkdirSync(work, { recursive: true });
	fs.copyFileSync(makeClip(home, "webcam.webm", 1), webcam);
	fs.writeFileSync(
		session,
		JSON.stringify({ screenVideoPath: old, webcamVideoPath: webcam, createdAt: Date.now() }),
	);
	const items = await library.evaluate(() => window.clipkeep.listLibrary());
	expect(items.map((item) => item.kept).sort()).toEqual([false, false, false, true]);
	const second = items.find((item) => item.name === name("Recording", 2));
	const third = items.find((item) => item.name === name("Recording", 3));
	await library.evaluate((file) => window.clipkeep.renameItem(file, "Demo"), second?.path ?? "");
	await library.evaluate((file) => window.clipkeep.keepItem(file, true), third?.path ?? "");

	await answer(0);
	await library.getByLabel("Where they go").selectOption("gone");
	await expect(library.getByLabel("Where they go")).toHaveValue("gone");
	await library.getByLabel("Remove recordings").selectOption("60");
	await expect.poll(() => fs.existsSync(old)).toBe(false);
	await expect.poll(() => [webcam, session].some((file) => fs.existsSync(file))).toBe(false);
	expect((await asked())[0]).toContain("recordings: 1, screenshots: 0");
	expect((await asked())[0]).toContain("can't be brought back");
	expect(left()).toEqual(["Demo", name("Recording", 3), name("Recording", 4)]);

	await library.getByRole("button", { name: "Recordings" }).click();
	const card = library.getByTestId("library-item").filter({
		has: library.getByRole("button", { name: `Open ${name("Recording", 3)}` }),
	});
	await expect(card.getByRole("button", { name: "Pin" })).toHaveAttribute("aria-pressed", "true");
	if (process.env.SHOTS) {
		await library.screenshot({ path: path.join(process.env.SHOTS, "pins.png") });
		await library.getByTestId("library-settings-tab").click();
		await library.screenshot({ path: path.join(process.env.SHOTS, "remove-old.png") });
	}
});

test("a file that the bin refuses stays, and so does one that is open", async () => {
	const refused = picture(name("Screenshot", 1), 100);
	const open = picture(name("Screenshot", 2), 100);
	const { userData } = await start();
	await library.evaluate((file) => window.clipkeep.editItem(file), open);
	await windowOf(app, "annotate");
	await answer(0);
	const tried = await app.evaluateHandle(({ shell }) => {
		const files: string[] = [];
		shell.trashItem = async (file) => {
			files.push(file);
			throw new Error("No bin here");
		};
		return files;
	});
	await library.getByLabel("Remove screenshots").selectOption("7");
	await expect.poll(() => tried.evaluate((files) => files)).toEqual([refused]);
	await expect
		.poll(() => fs.readFileSync(path.join(userData, "logs", "clipkeep.log"), "utf-8"))
		.toContain("couldn't be removed");
	expect(left()).toHaveLength(2);
});
