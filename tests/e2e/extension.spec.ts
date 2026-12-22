import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type BrowserContext, chromium, expect, type Page, test } from "@playwright/test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = path.join(__dirname, "../../extension");

const PAGE = `<!doctype html><title>Clients</title><body style="font:16px sans-serif">
	<h1 class="title">Clients</h1>
	<table id="clients"><thead><tr><th>Name</th><th>Spend</th></tr></thead><tbody>
	<tr><td>Acme</td><td>$10</td></tr><tr><td>Globex</td><td>$20</td></tr></tbody></table>
	<p id="contact">Write to jo.bloggs@example.com today</p>
	<button id="act" onclick="window.pressed = true">Archive</button></body>`;

let context: BrowserContext;
let server: http.Server;
let url: string;
let temp: string;

test.beforeAll(async () => {
	temp = fs.mkdtempSync(path.join(os.tmpdir(), "clipkeep-ext-"));
	const extension = path.join(temp, "extension");
	fs.cpSync(SOURCE, extension, { recursive: true });
	// A test can't click the browser's own toolbar or permission prompt, so allow the page here.
	const manifestPath = path.join(extension, "manifest.json");
	const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
	manifest.host_permissions = ["http://127.0.0.1/*", "http://localhost/*"];
	fs.writeFileSync(manifestPath, JSON.stringify(manifest));

	server = http.createServer((_request, response) => {
		response.setHeader("content-type", "text/html");
		response.end(PAGE);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
	context = await chromium.launchPersistentContext(path.join(temp, "profile"), {
		channel: "chromium",
		executablePath: process.env.CHROMIUM_PATH,
		args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
	});
});

test.afterAll(async () => {
	await context?.close();
	server?.close();
	fs.rmSync(temp, { recursive: true, force: true });
});

const worker = async () => context.serviceWorkers()[0] ?? context.waitForEvent("serviceworker");
const send = async (message: object) =>
	(await worker()).evaluate(async (payload) => {
		const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
		return chrome.tabs.sendMessage(tab.id, payload);
	}, message);
const isBlurred = (page: Page, selector: string) =>
	page.locator(selector).evaluate((element) => {
		for (let node: Element | null = element; node; node = node.parentElement) {
			if (getComputedStyle(node).filter.includes("blur")) return true;
		}
		return false;
	});

test("blurs what you click, whole columns and emails, and remembers them", async () => {
	const page = await context.newPage();
	await expect
		.poll(async () =>
			(await worker()).evaluate(async () =>
				(await chrome.scripting.getRegisteredContentScripts()).map(
					(script: { id: string }) => script.id,
				),
			),
		)
		.toEqual(["blur"]);
	await page.goto(url);
	expect(await isBlurred(page, "h1")).toBe(false);

	await send({ type: "pick" });
	await page.locator("h1").click();
	expect(await isBlurred(page, "h1")).toBe(true);

	// Clicking while choosing must not press the page's own buttons.
	await page.locator("#act").click();
	expect(await page.evaluate(() => "pressed" in window)).toBe(false);
	expect(await isBlurred(page, "#act")).toBe(true);
	await page.locator("#act").click();
	expect(await isBlurred(page, "#act")).toBe(false);

	await page.locator("tbody tr:nth-child(1) td:nth-child(1)").click({ modifiers: ["Shift"] });
	expect(await isBlurred(page, "tbody tr:nth-child(2) td:nth-child(1)")).toBe(true);
	expect(await isBlurred(page, "tbody tr:nth-child(1) td:nth-child(2)")).toBe(false);
	if (process.env.SHOTS) {
		await page.screenshot({ path: path.join(process.env.SHOTS, "extension.png") });
	}

	await page.keyboard.press("Escape");
	await page.locator("#act").click();
	expect(await page.evaluate(() => "pressed" in window)).toBe(true);

	const { host } = new URL(url);
	await send({ type: "emails", on: true, host });
	expect(await isBlurred(page, "#contact")).toBe(true);

	// A row and an email added later, the way a web app would.
	const added = await page.evaluate(() => {
		document
			.querySelector("tbody")
			?.insertAdjacentHTML("beforeend", "<tr><td>Initech</td><td id=late>a@b.co</td></tr>");
		return new Promise<string>((resolve) =>
			requestAnimationFrame(() =>
				resolve(getComputedStyle(document.querySelector("#late") as Element).filter),
			),
		);
	});
	expect(added).toContain("blur");
	expect(await isBlurred(page, "tbody tr:nth-child(3) td:nth-child(1)")).toBe(true);

	await page.reload();
	expect(await isBlurred(page, "h1")).toBe(true);
	expect(await isBlurred(page, "#contact")).toBe(true);
	await expect(page.locator("body")).toBeVisible();

	await send({ type: "clear", host });
	expect(await isBlurred(page, "h1")).toBe(false);
	expect(await isBlurred(page, "#contact")).toBe(false);
});

test("hides emails in form boxes that appear or fill in later, and table headers", async () => {
	const page = await context.newPage();
	await page.goto(url);
	const { host } = new URL(url);
	await send({ type: "emails", on: true, host });
	/** What the first paint after a change shows. */
	const nextPaint = (change: string) =>
		page.evaluate((code) => {
			new Function(code)();
			return new Promise<string>((resolve) =>
				requestAnimationFrame(() =>
					requestAnimationFrame(() =>
						resolve(getComputedStyle(document.querySelector("#box") as Element).filter),
					),
				),
			);
		}, change);
	const add =
		"const box = document.createElement('input'); box.id = 'box'; document.body.append(box);";
	expect(await nextPaint(`${add} box.value = 'sam@example.com';`)).toContain("blur");
	expect(await nextPaint("document.querySelector('#box').value = 'Sam';")).toBe("none");
	expect(await nextPaint("document.querySelector('#box').value = 'sam@example.com';")).toContain(
		"blur",
	);
	await send({ type: "emails", on: false, host });
	expect(await isBlurred(page, "#box")).toBe(false);

	await send({ type: "pick" });
	await page.locator("th:nth-child(2)").click({ modifiers: ["Shift"] });
	expect(await isBlurred(page, "th:nth-child(2)")).toBe(true);
	expect(await isBlurred(page, "tbody tr:nth-child(2) td:nth-child(2)")).toBe(true);
	expect(await isBlurred(page, "th:nth-child(1)")).toBe(false);
	await page.keyboard.press("Escape");
	await send({ type: "clear", host });
	await page.close();
});

test("clearing one site keeps what another site embedded in it has saved", async () => {
	const embedded = url.replace("127.0.0.1", "localhost");
	const page = await context.newPage();
	await page.goto(embedded);
	await send({ type: "pick" });
	await page.locator("h1").click();
	expect(await isBlurred(page, "h1")).toBe(true);

	await page.goto(url);
	await page.evaluate((src) => {
		const frame = document.createElement("iframe");
		frame.src = src;
		document.body.append(frame);
	}, embedded);
	const inside = page.frameLocator("iframe").locator("h1");
	const blurInside = () => inside.evaluate((element) => getComputedStyle(element).filter);
	await expect.poll(blurInside).toContain("blur");
	await send({ type: "clear", host: new URL(url).host });
	await expect.poll(blurInside).toBe("none");

	await page.goto(embedded);
	await expect.poll(() => isBlurred(page, "h1")).toBe(true);
	await page.close();
});

test("finds emails that are in pieces, and leaves the text beside whole ones alone", async () => {
	const page = await context.newPage();
	await page.goto(url);
	await page.evaluate(() => {
		document.body.insertAdjacentHTML(
			"beforeend",
			`<p id="bold">Ask <span id="jo">jo@<b>example.com</b></span> <i id="after">today</i></p>
			<p id="all"><span>sam</span><span>@</span><span>example</span><span>.com</span></p>
			<p id="beside"><span id="name">Acme</span><span id="whole">a@b.co</span></p>
			<p id="lines">Write @<br>example.com</p><p id="later"><span>kim@</span></p>`,
		);
	});
	const { host } = new URL(url);
	await send({ type: "emails", on: true, host });
	for (const hidden of ["#jo", "#all", "#whole"]) {
		expect(await isBlurred(page, hidden), hidden).toBe(true);
	}
	for (const shown of ["#after", "#name", "#lines", "#later", "h1"]) {
		expect(await isBlurred(page, shown), shown).toBe(false);
	}
	await page.evaluate(() =>
		document.querySelector("#later")?.insertAdjacentHTML("beforeend", "<b>example.com</b>"),
	);
	expect(await isBlurred(page, "#later")).toBe(true);
	await send({ type: "clear", host });
	await page.close();
});

test("Done and Escape stop choosing in every frame of the page", async () => {
	const page = await context.newPage();
	await page.goto(url);
	await page.evaluate(
		(src) => {
			const frame = document.createElement("iframe");
			frame.src = src;
			document.body.append(frame);
		},
		url.replace("127.0.0.1", "localhost"),
	);
	const frame = page.frameLocator("iframe");
	const button = frame.locator("#act");
	const pressed = () => button.evaluate(() => "pressed" in window);
	await expect(button).toBeVisible();

	await send({ type: "pick" });
	await button.click();
	expect(await pressed()).toBe(false);
	await button.click();
	// The bar is out of a test's reach, but Done and Escape do the same thing.
	await page.locator("h1").hover();
	await page.evaluate(() => window.focus());
	await page.keyboard.press("Escape");
	await expect
		.poll(async () => {
			await button.click();
			return pressed();
		})
		.toBe(true);
	expect(await button.evaluate((element) => getComputedStyle(element).filter)).toBe("none");
	await page.close();
});

test("the popup reads well", async () => {
	const id = new URL((await worker()).url()).host;
	const page = await context.newPage();
	await page.setViewportSize({ width: 328, height: 560 });
	await page.goto(`chrome-extension://${id}/popup.html`);
	await expect(page.getByText("Browser pages like this one can't be changed")).toBeVisible();
	await page.evaluate(() => {
		for (const id of ["controls", "blocked", "clear"]) {
			const element = document.getElementById(id);
			if (element) element.hidden = id === "blocked";
		}
	});
	await expect(page.getByRole("button", { name: "Choose what to blur" })).toBeVisible();
	if (process.env.SHOTS) {
		await page.screenshot({ path: path.join(process.env.SHOTS, "ext-popup-blur.png") });
	}
});
