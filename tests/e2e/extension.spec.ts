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

	const scriptPath = path.join(extension, "content.js");
	const broken = "chrome.storage.local.get = async () => { throw new Error('locked'); };";
	fs.writeFileSync(
		scriptPath,
		`if (location.hash === "#broken") ${broken}\n${fs.readFileSync(scriptPath, "utf8")}`,
	);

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
			<p id="lines">Write @<br>example.com</p><p id="later"><span>kim@</span></p>
			<p id="letters">${[..."letters@example.com"].map((one) => `<span>${one}</span>`).join("")}</p>
			<p id="unseen">un\u00adseen@exam\u200bple.com</p>
			<p>See <span id="contents" style="display: contents">con@example.com</span></p>`,
		);
	});
	const { host } = new URL(url);
	await send({ type: "emails", on: true, host });
	for (const hidden of ["#jo", "#all", "#whole", "#letters", "#unseen"]) {
		expect(await isBlurred(page, hidden), hidden).toBe(true);
	}
	for (const shown of ["#after", "#name", "#lines", "#later", "h1"]) {
		expect(await isBlurred(page, shown), shown).toBe(false);
	}
	// Blurring this one does nothing, so its text is covered instead.
	const covered = await page.evaluate(() =>
		[...((CSS.highlights.get("clipkeep-email") ?? []) as Iterable<Range>)].map(String),
	);
	expect(covered).toEqual(["con@example.com"]);
	await page.evaluate(() =>
		document.querySelector("#later")?.insertAdjacentHTML("beforeend", "<b>example.com</b>"),
	);
	expect(await isBlurred(page, "#later")).toBe(true);
	await send({ type: "clear", host });
	await page.close();
});

test("finds emails that aren't ordinary text, and puts everything back afterwards", async () => {
	const page = await context.newPage();
	await page.goto(url);
	await page.evaluate(() => {
		document.title = "Inbox of jo@example.com";
		document.body.insertAdjacentHTML(
			"beforeend",
			`<style>#drawn::after { content: attr(data-of) } #fixed::before { content: "sam@example.com" }</style>
			<p><select id="list"><option>Everyone</option><option value="1" selected>Jo (jo@example.com)</option>
				<option label="Sam sam@example.com">2</option></select> <select id="plain"><option>Acme</option></select></p>
			<p><input id="hint" placeholder="jo@example.com"> <input id="other" placeholder="Name"></p>
			<p id="drawn" data-of="jo@example.com"></p><p id="fixed"></p><p id="later"></p>
			<p id="inside">jo.bloggs@localhost</p><p id="accents">zoë@bücher.example</p>
			<p><img id="gone" alt="jo@example.com" src="data:,"> <input list="known"><datalist id="known"><option value="jo@example.com"></option><option value="Acme"></option></datalist></p>
			<p id="tip" title="Write to jo@example.com">Hover</p>
			<svg width="300" height="30"><text id="chart" y="20"><title>jo@example.com</title>jo@example.com</text></svg>`,
		);
	});
	const { host } = new URL(url);
	const before = await page.locator("body").innerHTML();
	const labels = () =>
		page
			.locator("#list option")
			.evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).label));

	await send({ type: "emails", on: true, host });
	const hidden = ["#list", "#hint", "#drawn", "#fixed", "#inside", "#accents", "#chart", "#gone"];
	for (const one of hidden) await expect.poll(() => isBlurred(page, one), one).toBe(true);
	for (const one of ["#plain", "#other", "#later", "#tip"]) {
		expect(await isBlurred(page, one), one).toBe(false);
	}
	expect(await labels()).toEqual(["Everyone", "Jo (•••)", "Sam •••"]);
	expect(await page.locator("#list").inputValue()).toBe("1");
	await expect(page).toHaveTitle("Inbox of •••");
	await page.locator("#tip").hover();
	await expect(page.locator("#tip")).toHaveAttribute("title", "Write to •••");
	await page.locator("h1").hover();
	await expect(page.locator("#tip")).toHaveAttribute("title", "Write to jo@example.com");
	// The way an app fills things in later.
	await page.evaluate(() => {
		document.querySelector("#later")?.setAttribute("id", "drawn");
		document.querySelectorAll("#drawn")[1].setAttribute("data-of", "kim@example.com");
		document.querySelector("#list")?.append(new Option("kim@example.com"));
		const labelled = document.createElement("option");
		labelled.label = "lee@example.com";
		document.querySelector("#list")?.append(labelled);
		document.querySelector("#tip")?.insertAdjacentHTML("afterend", '<p id="fixed"></p>');
	});
	expect(await isBlurred(page, "#drawn >> nth=1")).toBe(true);
	expect(await isBlurred(page, "#fixed >> nth=1")).toBe(true);
	expect((await labels()).slice(-2)).toEqual(["•••", "•••"]);
	const suggested = page.locator("#known option:enabled");
	expect(await suggested.evaluateAll((all) => all.map((one) => one.getAttribute("value")))).toEqual(
		["Acme"],
	);
	if (process.env.SHOTS) {
		const file = path.join(process.env.SHOTS, "emails.png");
		await page.screenshot({ path: file, caret: "initial" });
	}

	await page.evaluate(() => {
		document.querySelectorAll("#drawn")[1].remove();
		for (let i = 0; i < 2; i++) document.querySelector("#list")?.lastElementChild?.remove();
		document.querySelectorAll("#fixed")[1].remove();
		document.querySelector("#fixed")?.insertAdjacentHTML("afterend", '<p id="later"></p>');
	});
	await page.locator("#chart").hover();
	await send({ type: "emails", on: false, host });
	await expect(page).toHaveTitle("Inbox of jo@example.com");
	expect(await isBlurred(page, "#list")).toBe(false);
	const after = await page
		.locator("body")
		.evaluate((body) => body.innerHTML.replace(/ data-clipkeep-email=""/g, ""));
	expect(after).toBe(before);
	await send({ type: "clear", host });
	await page.close();
});

test("text of any size can't be read any more", async () => {
	const page = await context.newPage();
	await page.goto(url);
	const sizes = [14, 40, 64, 120];
	await page.evaluate((all) => {
		const rows = all.map(
			(size) =>
				`<div class="figure" style="font: 700 ${size}px/1.4 Arial; color: #111 !important; transition: all 3s">$48,392</div>`,
		);
		document.body.innerHTML = `<style>.fancy { color: transparent !important; background: linear-gradient(red, blue); background-clip: text; -webkit-text-fill-color: transparent !important }</style>
			${rows.join("")}<div class="fancy" style="font: 700 90px Arial">$48,392</div>`;
	}, sizes);
	/** How much the brightness changes from one pixel to the next, at the sharpest edge. */
	const sharpest = async (index: number) => {
		const png = await page.locator(".figure, .fancy").nth(index).screenshot();
		return page.evaluate(
			async (data) => {
				const picture = await createImageBitmap(await (await fetch(data)).blob());
				const canvas = new OffscreenCanvas(picture.width, picture.height);
				const ctx = canvas.getContext("2d");
				if (!ctx) return 255;
				ctx.drawImage(picture, 0, 0);
				const { data: pixels } = ctx.getImageData(0, 0, picture.width, picture.height);
				let most = 0;
				for (let i = 4; i < pixels.length; i += 4) {
					if ((i / 4) % picture.width) most = Math.max(most, Math.abs(pixels[i] - pixels[i - 4]));
				}
				return most;
			},
			`data:image/png;base64,${png.toString("base64")}`,
		);
	};
	expect(await sharpest(3)).toBeGreaterThan(100);
	await send({ type: "pick" });
	await page
		.locator(".figure")
		.first()
		.click({ modifiers: ["Shift"] });
	await page.locator(".fancy").click();
	await page.keyboard.press("Escape");
	if (process.env.SHOTS) {
		await page.screenshot({ path: path.join(process.env.SHOTS, "sizes.png") });
	}
	for (let index = 0; index <= sizes.length; index++) {
		expect(await sharpest(index), `row ${index}`).toBeLessThan(10);
	}
	await send({ type: "clear", host: new URL(url).host });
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

test("hides emails in web components and in text with nothing around it", async () => {
	const page = await context.newPage();
	await page.goto(url);
	const { host } = new URL(url);
	await page.evaluate(() => {
		const inside = (tag: string, mode: ShadowRootMode, html: string) => {
			const element = document.createElement(tag);
			const root = element.attachShadow({ mode });
			root.innerHTML = html;
			document.body.append(element);
			return root;
		};
		const roots = {
			open: inside("div", "open", "<p>ann@example.com</p><i>Plain</i>"),
			closed: inside("x-card", "closed", "<p>bob@example.com</p><i>Plain</i>"),
		};
		Object.assign(window, { roots });
	});
	await send({ type: "emails", on: true, host });
	const filterIn = (which: string, selector: string) =>
		page.evaluate(
			([name, target]) => {
				const { roots } = window as unknown as { roots: Record<string, ShadowRoot> };
				return getComputedStyle(roots[name].querySelector(target) as Element).filter;
			},
			[which, selector],
		);
	for (const which of ["open", "closed"]) {
		expect(await filterIn(which, "p"), which).toContain("blur");
		expect(await filterIn(which, "i"), which).toBe("none");
	}

	// A component that only gets its insides later, and one that changes them.
	await page.evaluate(() => {
		class Late extends HTMLElement {}
		customElements.define("x-late", Late);
		const element = document.createElement("x-late");
		const later = document.createElement("x-late");
		document.body.append(element, later);
		const { roots } = window as unknown as { roots: Record<string, ShadowRoot> };
		roots.open.innerHTML = "<section>cat@example.com</section>";
		setTimeout(() => {
			roots.late = element.attachShadow({ mode: "closed" });
			roots.late.innerHTML = "<p>dan@example.com</p>";
		}, 100);
		setTimeout(() => {
			roots.later = later.attachShadow({ mode: "open" });
			roots.later.innerHTML = "<p>fay@example.com</p>";
		}, 2500);
	});
	await expect.poll(() => filterIn("open", "section")).toContain("blur");
	for (const which of ["late", "later"]) {
		await expect.poll(() => filterIn(which, "p").catch(() => "")).toContain("blur");
	}

	// Text straight in the page: only that text may go, and the page stays readable.
	await page.evaluate(() => document.body.append("Ask eve@example.com"));
	const loose = () =>
		page.evaluate(() =>
			[...((CSS.highlights.get("clipkeep-email") ?? []) as Iterable<Range>)].map(String),
		);
	await expect.poll(loose).toEqual(["Ask eve@example.com"]);
	expect(await isBlurred(page, "h1")).toBe(false);
	if (process.env.SHOTS) {
		await page.screenshot({ path: path.join(process.env.SHOTS, "ext-loose.png") });
	}

	await send({ type: "clear", host });
	expect(await filterIn("closed", "p")).toBe("none");
	expect(await loose()).toEqual([]);
	await page.close();
});

test("covers frames that are added later, also those without an address", async () => {
	const page = await context.newPage();
	await page.goto(url);
	const { host } = new URL(url);
	await send({ type: "emails", on: true, host });
	await page.evaluate((src) => {
		const own = document.createElement("iframe");
		own.id = "own";
		own.srcdoc = "<p>fay@example.com</p>";
		const site = document.createElement("iframe");
		site.id = "site";
		site.src = src;
		const blank = document.createElement("iframe");
		blank.id = "blank";
		document.body.append(own, site, blank);
		blank.contentDocument?.body.insertAdjacentHTML("beforeend", "<p>gus@example.com</p>");
	}, url);
	for (const id of ["own", "site", "blank"]) {
		const text = page.frameLocator(`#${id}`).locator("p");
		await expect
			.poll(() => text.evaluate((element) => getComputedStyle(element).filter), { message: id })
			.toContain("blur");
	}
	await send({ type: "clear", host });
	await page.close();
});

test("hides the whole page when the saved blurs can't be read", async () => {
	const page = await context.newPage();
	await page.goto(`${url}#broken`);
	const notice = page.getByRole("alert");
	await expect(notice).toContainText("couldn't read the blurs you saved");
	expect(await isBlurred(page, "h1")).toBe(true);
	await notice.getByRole("button", { name: "Show the page" }).click();
	await expect(notice).toHaveCount(0);
	expect(await isBlurred(page, "h1")).toBe(false);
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
