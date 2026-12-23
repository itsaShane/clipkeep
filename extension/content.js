(() => {
	if (window.__clipkeepBlur) return;
	window.__clipkeepBlur = true;

	/** A frame without an address of its own belongs to the page that made it. */
	const HOST = location.host || (self.origin === "null" ? "" : new URL(self.origin).host);
	const KEY = `site:${HOST}`;
	/** Characters nobody sees, such as a soft hyphen, which a page may put inside an email. */
	const UNSEEN = "\\u00ad\\u200b-\\u200d\\u2060\\ufeff";
	const LETTER = `\\p{L}\\p{M}\\p{N}_${UNSEEN}`;
	/** Also one without a dot, such as those inside a company. */
	const EMAIL = new RegExp(`[${LETTER}.+%'-]+@[${LETTER}-]+(\\.[${LETTER}-]+)*`, "u");
	/** For text joined from pieces, where one without a dot could be anything. */
	const DOTTED = new RegExp(`[${LETTER}.+%'-]+@[${LETTER}-]+(\\.[${LETTER}-]+)+`, "u");
	const withoutEmails = (text) => text.replace(new RegExp(EMAIL, "gu"), "•••");
	/** No email is longer than this. */
	const EMAIL_LENGTH = 254;
	const EMAIL_MARK = "data-clipkeep-email";
	/** What the label of an option was before it was covered. */
	const LABEL = "data-clipkeep-label";
	/** A suggestion for a text box that was switched off. */
	const SUGGESTION = "data-clipkeep-suggestion";
	/** Also how the styles of a copy from before an update are recognised, so it can't change. */
	const BLUR = "filter: blur(12px) !important; user-select: none !important;";
	/** More than any rule of the page itself. */
	const FIRST = ":not(#_#_#_)";
	/**
	 * One blur can't suit every size: large text shines through what makes small text unreadable.
	 * So text is replaced by a shadow of itself that grows with the letters.
	 */
	const SMEAR = `
	&${FIRST}, & *${FIRST}, & *${FIRST}::before, & *${FIRST}::after, &${FIRST}::before, &${FIRST}::after,
	&${FIRST}::placeholder, & *${FIRST}::placeholder, &${FIRST}::selection, & *${FIRST}::selection {
		color: transparent !important;
		-webkit-text-fill-color: transparent !important;
		-webkit-text-stroke-color: transparent !important;
		text-shadow: 0 0 0.8em rgb(110 110 110), 0 0 0.8em rgb(110 110 110) !important;
		background-clip: border-box !important;
		transition: none !important;
	}
	&:is(text, tspan, textPath)${FIRST}, & :is(text, tspan, textPath)${FIRST} {
		fill: transparent !important;
		stroke: transparent !important;
	}`;
	const HIDE = `${BLUR} transition: none !important; ${SMEAR}`;
	/** For text that has no element around it to blur. */
	const LOOSE = "clipkeep-email";
	const HIDE_EMAILS = `[${EMAIL_MARK}] { ${HIDE} }
::highlight(${LOOSE}) { color: transparent; background-color: rgb(128 128 128 / 0.5); text-shadow: none; }`;
	const EMPTY = { selectors: [], emails: false };

	let rules = EMPTY;
	let picking = false;
	let hovered = null;
	let ui = null;

	// ---------------------------------------------------------------- hiding things

	const style = document.createElement("style");
	const attachStyle = () => {
		const parent = document.head ?? document.documentElement;
		if (parent && !style.isConnected) parent.append(style);
	};

	/** A rule per selector, so that one the page can't parse doesn't switch off the others. */
	function applyRules() {
		attachStyle();
		style.textContent = rules.selectors.map((selector) => `${selector} { ${HIDE} }`).join("\n");
		if (rules.emails) style.textContent += `\n${HIDE_EMAILS}`;
		for (const inner of shadows.values()) inner.textContent = rules.emails ? HIDE_EMAILS : "";
		if (!rules.emails) {
			loose.clear();
			looseRanges = new WeakMap();
			uncoverAll();
		}
	}

	const NOT_SHOWN = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TITLE", "TEMPLATE"]);
	const TOO_BIG = new Set(["BODY", "HTML"]);
	/** Whether blurring an element does anything: one that is laid out as if it weren't there can't. */
	const canBlur = (element) =>
		!TOO_BIG.has(element.tagName) && getComputedStyle(element).display !== "contents";
	const loose = new Highlight();
	let looseRanges = new WeakMap();
	/** Hides a piece of text through what is around it, or by itself when that isn't possible. */
	function hideText(text) {
		const parent = text.parentElement;
		if (parent && canBlur(parent)) {
			parent.setAttribute(EMAIL_MARK, "");
			return;
		}
		const range = looseRanges.get(text) ?? document.createRange();
		range.selectNodeContents(text);
		looseRanges.set(text, range);
		loose.add(range);
		CSS.highlights.set(LOOSE, loose);
	}
	const INLINE = new Set(
		"A ABBR B BDI CITE CODE EM FONT I KBD LABEL MARK Q S SAMP SMALL SPAN STRONG SUB SUP U WBR".split(
			" ",
		),
	);
	const isInline = (element) => INLINE.has(element.tagName) || element.tagName.includes("-");
	function blockOf(node) {
		let around = node.parentNode;
		while (around instanceof Element && around.parentNode && isInline(around)) {
			around = around.parentNode;
		}
		return around;
	}

	/** An email can be in pieces, such as one with its domain in bold: join this text's neighbours. */
	function markSplit(node) {
		const block = blockOf(node);
		if (!block) return;
		const pieces = [node];
		const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
		for (const [step, add] of [
			["previousNode", "unshift"],
			["nextNode", "push"],
		]) {
			walker.currentNode = node;
			// Some pages put every letter in an element of its own.
			for (let left = EMAIL_LENGTH; left > 0; ) {
				const next = walker[step]();
				if (!next || next === block) break;
				if (next.nodeType === Node.ELEMENT_NODE) {
					if (isInline(next)) continue;
					break;
				}
				if (blockOf(next) !== block) break;
				pieces[add](next);
				left -= Math.max(1, next.length);
			}
		}
		// Whole emails are hidden already, and mustn't take the text beside them along.
		const texts = pieces.map(({ data }) => (DOTTED.test(data) ? " ".repeat(data.length) : data));
		const found = DOTTED.exec(texts.join(""));
		if (!found) return;
		let start = 0;
		const parts = pieces.filter((_piece, index) => {
			const from = start;
			start += texts[index].length;
			return start > found.index && from < found.index + found[0].length;
		});
		const range = document.createRange();
		range.setStart(parts[0], 0);
		range.setEnd(parts.at(-1), parts.at(-1).length);
		const around = range.commonAncestorContainer;
		if (around instanceof Element && canBlur(around)) {
			around.setAttribute(EMAIL_MARK, "");
		} else {
			for (const part of parts) hideText(part);
		}
	}

	function markText(node, changed) {
		const parent = node.parentElement;
		if (NOT_SHOWN.has(parent?.tagName.toUpperCase())) return;
		if (parent instanceof HTMLOptionElement) {
			coverOption(parent);
			return;
		}
		if (EMAIL.test(node.data)) hideText(node);
		// Every email has an @, so on a whole page only the text with one needs a closer look.
		if (DOTTED.test(node.data)) return;
		if (changed ? node.data.trim() : node.data.includes("@")) markSplit(node);
	}

	/** A list of options opens outside the page, where nothing can be blurred. */
	function coverOption(option) {
		if (option.closest("datalist")) {
			if (option.disabled || !EMAIL.test(`${option.value} ${option.label}`)) return;
			// Those that are switched off aren't suggested.
			option.disabled = true;
			option.setAttribute(SUGGESTION, "");
			return;
		}
		const original = option.getAttribute(LABEL) ?? option.getAttribute("label");
		const shown = original || option.text;
		if (EMAIL.test(shown)) {
			if (!option.hasAttribute(LABEL)) option.setAttribute(LABEL, original ?? "");
			const covered = withoutEmails(shown);
			if (option.label !== covered) option.label = covered;
		} else uncoverOption(option);
	}
	function uncoverOption(option) {
		const original = option.getAttribute(LABEL);
		if (original === null) return;
		option.removeAttribute(LABEL);
		if (original) option.label = original;
		else option.removeAttribute("label");
	}

	/** What an element shows that isn't text in the page: from its attributes, or from a style. */
	function markElement(element) {
		if (element instanceof HTMLOptionElement) coverOption(element);
		// Shown when a picture can't be loaded.
		else if (EMAIL.test(element.alt)) element.setAttribute(EMAIL_MARK, "");
		else markGenerated(element);
	}
	/** Text that comes from a style, which is nowhere in the page itself. */
	function markGenerated(element) {
		const isEmail = ["::before", "::after"].some((part) =>
			EMAIL.test(getComputedStyle(element, part).content),
		);
		if (isEmail && canBlur(element)) element.setAttribute(EMAIL_MARK, "");
	}
	const hasAt = (element) => {
		for (const { value } of element.attributes) if (value.includes("@")) return true;
		return false;
	};
	/** Asking the browser about every element's style is fine for this many: a whole page, or a change. */
	const MANY = { page: 4000, change: 500 };
	function markElements(root) {
		const elements = [...root.querySelectorAll("*")];
		if (root instanceof Element) elements.unshift(root);
		const all = elements.length < (root instanceof Element ? MANY.change : MANY.page);
		for (const element of elements) {
			if (all || hasAt(element)) markElement(element);
			enterShadow(element);
		}
	}
	function markEmails(root) {
		if (root.nodeType === Node.TEXT_NODE) {
			markText(root, true);
			return;
		}
		if (!("querySelectorAll" in root)) return;
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		let last = null;
		while (walker.nextNode()) {
			// The first and the last may finish an email that was already there around them.
			markText(walker.currentNode, !last);
			last = walker.currentNode;
		}
		if (last) markText(last, true);
		markElements(root);
	}

	// ---------------------------------------------------------------- what is shown outside the page

	/** The tab's title, before and after its emails were taken out. */
	let tab = null;
	function coverTab() {
		if (window !== window.top || !EMAIL.test(document.title)) return;
		const original = document.title;
		document.title = withoutEmails(original);
		tab = { original, covered: document.title };
	}

	/** What the pointer or the keyboard is on shows its title in a small window of its own. */
	const tooltips = new Map();
	const isChosen = (element) =>
		rules.selectors.some((selector) => {
			try {
				return element.closest(selector);
			} catch {
				return false;
			}
		});
	function uncoverTooltip(holder) {
		const { original, covered } = tooltips.get(holder);
		tooltips.delete(holder);
		if (holder instanceof SVGElement) {
			if (holder.textContent === covered) holder.textContent = original;
		} else if (holder.title === covered) holder.title = original;
	}
	function coverTooltips(event) {
		const path = event.composedPath().filter((node) => node instanceof Element);
		const holders = path.flatMap((element) =>
			element instanceof SVGElement
				? [...element.children].filter((child) => child.localName === "title")
				: [element],
		);
		for (const holder of tooltips.keys()) if (!holders.includes(holder)) uncoverTooltip(holder);
		for (const holder of holders) {
			const inDrawing = holder instanceof SVGElement;
			const original = inDrawing ? holder.textContent : holder.title;
			if (!original || tooltips.has(holder)) continue;
			const chosen = isChosen(holder);
			if (!chosen && !(rules.emails && EMAIL.test(original))) continue;
			const covered = chosen ? "•••" : withoutEmails(original);
			if (inDrawing) holder.textContent = covered;
			else holder.title = covered;
			tooltips.set(holder, { original, covered });
		}
	}
	for (const type of ["pointerover", "focusin"]) {
		document.addEventListener(type, coverTooltips, true);
	}

	function uncoverAll() {
		for (const holder of tooltips.keys()) uncoverTooltip(holder);
		if (tab && document.title === tab.covered) document.title = tab.original;
		tab = null;
		for (const root of [document, ...shadows.keys()]) {
			for (const option of root.querySelectorAll(`[${LABEL}]`)) uncoverOption(option);
			for (const option of root.querySelectorAll(`[${SUGGESTION}]`)) {
				option.disabled = false;
				option.removeAttribute(SUGGESTION);
			}
		}
	}

	// ---------------------------------------------------------------- web components

	/**
	 * The insides of web components, each with the style that hides emails there: the page's own
	 * styles and searches stop at their edge.
	 */
	const shadows = new Map();
	/** Components that have no inside yet, and for how many frames they have been ready to make one. */
	const waiting = new Map();
	const CAN_HAVE_SHADOW = new Set(
		"ARTICLE ASIDE BLOCKQUOTE BODY DIV FOOTER H1 H2 H3 H4 H5 H6 HEADER MAIN NAV P SECTION SPAN".split(
			" ",
		),
	);

	function enterShadow(element) {
		const isComponent = element.tagName.includes("-");
		if (!(element instanceof HTMLElement)) return;
		if (!isComponent && !CAN_HAVE_SHADOW.has(element.tagName)) return;
		// A copy left over from before an update can only see the ones that are open to everyone.
		const root = chrome.runtime?.id
			? chrome.dom.openOrClosedShadowRoot(element)
			: element.shadowRoot;
		if (!root) {
			if (isComponent && !waiting.has(element)) waiting.set(element, 0);
			return;
		}
		waiting.delete(element);
		if (shadows.has(root)) return;
		// As in the page itself: what a copy from before an update hid must stay clearable.
		for (const other of root.querySelectorAll("style")) {
			if (other.textContent.includes(BLUR)) other.remove();
		}
		const inner = document.createElement("style");
		inner.textContent = HIDE_EMAILS;
		root.append(inner);
		shadows.set(root, inner);
		observer.observe(root, WATCH);
		root.addEventListener("load", coverNewFrame, true);
		root.addEventListener("pointerover", coverTooltips, true);
		root.addEventListener("focusin", coverTooltips, true);
		markEmails(root);
	}

	function tendShadows() {
		for (const [element, frames] of waiting) {
			if (!element.isConnected) waiting.delete(element);
			else if (element.matches(":defined")) {
				// Most never make one, so after the first second look at them only now and then.
				if (frames > 60 && frames % 20 > 0) {
					waiting.set(element, frames + 1);
					continue;
				}
				waiting.set(element, frames + 1);
				enterShadow(element);
			}
		}
		for (const [root, inner] of shadows) {
			if (!root.isConnected) {
				inner.remove();
				shadows.delete(root);
			} else if (inner.parentNode !== root) root.append(inner);
		}
	}

	/**
	 * A page can fill in a field without the browser telling anyone, so look at all of them just
	 * before each paint for as long as emails are being hidden.
	 */
	const hidesField = (field) => {
		if (field instanceof HTMLSelectElement) {
			return [...field.selectedOptions].some((option) => option.hasAttribute(LABEL));
		}
		return field.type === "email" || EMAIL.test(field.value || field.placeholder);
	};
	let watching = false;
	function watchFields() {
		watching = rules.emails;
		if (!watching) return;
		tendShadows();
		coverTab();
		for (const root of [document, ...shadows.keys()]) {
			for (const field of root.querySelectorAll("input, textarea, select")) {
				const hide = hidesField(field);
				if (hide !== field.hasAttribute(EMAIL_MARK)) field.toggleAttribute(EMAIL_MARK, hide);
			}
		}
		requestAnimationFrame(watchFields);
	}

	// This runs before the browser paints, so new content is never on screen unblurred.
	const WATCH = { childList: true, subtree: true, characterData: true, attributes: true };
	const observer = new MutationObserver((changes) => {
		attachStyle();
		if (!rules.emails) return;
		coverTab();
		for (const change of changes) {
			if (change.type === "characterData") markText(change.target, true);
			if (change.type === "attributes") {
				if (!change.target.getAttribute(change.attributeName)?.includes("@")) continue;
				// The page gave an option another label, so the one kept from before is out of date.
				if (change.attributeName === "label") change.target.removeAttribute(LABEL);
				if (change.attributeName !== LABEL) markElement(change.target);
			}
			for (const node of change.addedNodes) markEmails(node);
		}
	});
	observer.observe(document, WATCH);

	// This runs in the frames that exist when it starts. One that loads later has to be asked for.
	function coverNewFrame(event) {
		if (event.target instanceof HTMLIFrameElement && chrome.runtime?.id) {
			chrome.runtime.sendMessage({ type: "cover" }).catch(() => undefined);
		}
	}
	document.addEventListener("load", coverNewFrame, true);
	// Only with all the page's styles there is it certain which elements can be blurred.
	window.addEventListener("load", () => {
		if (rules.emails) markEmails(document);
	});

	document.addEventListener(
		"input",
		(event) => {
			const field = event.composedPath()[0];
			if (rules.emails && "value" in field) {
				field.toggleAttribute(EMAIL_MARK, hidesField(field));
			}
		},
		true,
	);

	function setRules(next) {
		rules = { ...EMPTY, ...next };
		applyRules();
		if (rules.emails) for (const root of [document, ...shadows.keys()]) markEmails(root);
		if (!watching) watchFields();
		updateBar();
	}

	async function save(next) {
		setRules(next);
		await chrome.storage.local.set({ [KEY]: rules });
	}

	// ---------------------------------------------------------------- naming an element

	const matches = (selector) => {
		try {
			return document.querySelectorAll(selector);
		} catch {
			return [];
		}
	};
	/** Names a build tool made up, such as "css-1x2y3z" or "r7", change with every release. */
	const isStable = (name) => /^[a-z][a-z_-]*$/i.test(name) && name.length > 2;

	function selectorFor(element) {
		const parts = [];
		for (let node = element; node && node !== document.documentElement; node = node.parentElement) {
			const testId = node.getAttribute("data-testid");
			const own =
				node.id && isStable(node.id)
					? `#${CSS.escape(node.id)}`
					: testId
						? `[data-testid="${CSS.escape(testId)}"]`
						: null;
			if (own && matches(own).length === 1) {
				parts.unshift(own);
				break;
			}
			const tag = CSS.escape(node.localName);
			if (node === document.body) {
				parts.unshift(tag);
				break;
			}
			const siblings = [...(node.parentElement?.children ?? [])].filter(
				(other) => other.localName === node.localName,
			);
			parts.unshift(
				siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(node) + 1})` : tag,
			);
		}
		return parts.join(" > ");
	}

	/** Everything like this one: the whole column of a table, or every card in a list. */
	function similarSelector(element) {
		const cell = element.closest("td, th, [role=cell], [role=gridcell]");
		if (cell?.parentElement) {
			const column = [...cell.parentElement.children].indexOf(cell) + 1;
			const table = cell.closest("table, [role=table], [role=grid]");
			if (table) {
				const row = cell.matches("td, th") ? "tr > *" : "[role=row] > *";
				return `${selectorFor(table)} ${row}:nth-child(${column})`;
			}
		}
		const classes = [...element.classList].map((name) => `.${CSS.escape(name)}`).join("");
		const byClass = `${CSS.escape(element.localName)}${classes}`;
		if (classes && matches(byClass).length > 1) return byClass;
		// No useful classes: the same spot inside each of the repeated parents.
		for (
			let node = element.parentElement, tail = CSS.escape(element.localName);
			node && node !== document.body;
			node = node.parentElement
		) {
			const parent = node.parentElement;
			const twins = [...(parent?.children ?? [])].filter(
				(other) => other.localName === node.localName,
			);
			if (parent && twins.length > 1) {
				return `${selectorFor(parent)} > ${CSS.escape(node.localName)} > ${tail}`;
			}
			tail = `${CSS.escape(node.localName)} > ${tail}`;
		}
		return selectorFor(element);
	}

	// ---------------------------------------------------------------- choosing with the mouse

	const isOurs = (event) => ui && event.composedPath().includes(ui.host);

	function choose(element, everythingLikeIt) {
		const covering = rules.selectors.filter((selector) => {
			try {
				return element.closest(selector);
			} catch {
				return false;
			}
		});
		if (covering.length > 0) {
			save({ ...rules, selectors: rules.selectors.filter((one) => !covering.includes(one)) });
			return;
		}
		const selector = everythingLikeIt ? similarSelector(element) : selectorFor(element);
		save({ ...rules, selectors: [...rules.selectors, selector] });
	}

	function outline(target) {
		let element = target;
		while (element?.parentElement && getComputedStyle(element).display === "contents") {
			element = element.parentElement;
		}
		hovered = element;
		if (!ui) return;
		const box = element?.getBoundingClientRect();
		Object.assign(ui.box.style, {
			display: box ? "block" : "none",
			left: `${box?.left ?? 0}px`,
			top: `${box?.top ?? 0}px`,
			width: `${box?.width ?? 0}px`,
			height: `${box?.height ?? 0}px`,
		});
	}

	function swallow(event) {
		if (isOurs(event)) return;
		event.preventDefault();
		event.stopImmediatePropagation();
	}
	const handlers = {
		pointermove(event) {
			if (isOurs(event)) outline(null);
			else if (event.target instanceof Element) outline(event.target);
		},
		click(event) {
			if (isOurs(event)) return;
			swallow(event);
			if (hovered) choose(hovered, event.shiftKey);
		},
		pointerdown(event) {
			// A finger points at nothing until it touches the screen.
			if (event.pointerType !== "mouse") handlers.pointermove(event);
			swallow(event);
		},
		pointerup: swallow,
		mousedown: swallow,
		mouseup: swallow,
		keydown(event) {
			if (event.key === "Escape") {
				swallow(event);
				stopEverywhere();
			} else if (event.key === "ArrowUp" && hovered?.parentElement) {
				swallow(event);
				if (hovered.parentElement !== document.documentElement) outline(hovered.parentElement);
			}
		},
		scroll() {
			outline(null);
		},
	};

	function startPicking() {
		if (picking) return;
		picking = true;
		showUi();
		for (const [type, handler] of Object.entries(handlers)) {
			window.addEventListener(type, handler, true);
		}
	}
	function stopPicking() {
		picking = false;
		for (const [type, handler] of Object.entries(handlers)) {
			window.removeEventListener(type, handler, true);
		}
		ui?.host.remove();
		ui = null;
		hovered = null;
	}

	/** The page's frames all started choosing together, so tell every one of them. */
	function tellFrames(message) {
		// A copy left over from before an update has no one to tell.
		if (!chrome.runtime?.id) return;
		chrome.runtime.sendMessage({ type: "frames", message }).catch(() => undefined);
	}
	function stopEverywhere() {
		stopPicking();
		tellFrames({ type: "stop" });
	}

	function showUi() {
		const host = document.createElement("div");
		host.style.cssText =
			"all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;";
		const root = host.attachShadow({ mode: "closed" });
		root.innerHTML = `
			<style>
				.box { position: fixed; display: none; box-sizing: border-box; border: 2px solid #34b27b; background: rgb(52 178 123 / 0.15); border-radius: 3px; }
				.bar { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); pointer-events: auto; display: flex; align-items: center; gap: 12px; padding: 10px 12px 10px 16px; border-radius: 12px; background: #111318; color: #fff; font: 500 14px system-ui, sans-serif; box-shadow: 0 8px 30px rgb(0 0 0 / 0.35); max-width: calc(100vw - 32px); box-sizing: border-box; }
				.hint { color: rgb(255 255 255 / 0.7); font-weight: 400; }
				button { font: inherit; color: #fff; background: rgb(255 255 255 / 0.12); border: 0; border-radius: 8px; padding: 7px 12px; cursor: pointer; white-space: nowrap; }
				button:hover { background: rgb(255 255 255 / 0.22); }
				button.done { background: #34b27b; color: #06150e; }
			</style>
			<div class="box"></div>
			<div class="bar">
				<span><span class="count"></span> <span class="hint">Click to blur or unblur. Shift-click blurs everything like it.</span></span>
				<button class="clear">Clear all</button>
				<button class="done">Done</button>
			</div>`;
		const bar = root.querySelector(".bar");
		// Frames inside the page can be clicked too, but one bar is enough.
		if (window !== window.top) bar.style.display = "none";
		root.querySelector(".clear").onclick = () => {
			save(EMPTY);
			tellFrames({ type: "clear", host: HOST });
		};
		root.querySelector(".done").onclick = stopEverywhere;
		document.documentElement.append(host);
		ui = { host, box: root.querySelector(".box"), count: root.querySelector(".count") };
		updateBar();
	}
	function updateBar() {
		if (!ui) return;
		const count = rules.selectors.length;
		ui.count.textContent = count === 0 ? "Nothing blurred yet." : `${count} blurred.`;
	}

	// ---------------------------------------------------------------- starting up

	async function readRules() {
		for (let tries = 3; ; tries--) {
			try {
				return (await chrome.storage.local.get(KEY))[KEY];
			} catch (error) {
				if (tries === 1) throw error;
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
		}
	}

	/** Without the saved blurs there is no telling what must stay hidden, so hide everything. */
	function hideEverything() {
		attachStyle();
		style.textContent = `body { filter: blur(24px) !important; pointer-events: none !important; ${SMEAR} }`;
		if (window !== window.top) return;
		const notice = document.createElement("div");
		notice.style.cssText = "all: initial; position: fixed; z-index: 2147483647;";
		notice.attachShadow({ mode: "open" }).innerHTML = `
			<style>
				div { position: fixed; top: 24px; left: 50%; transform: translateX(-50%); display: flex; gap: 12px; align-items: center; padding: 12px 16px; border-radius: 12px; background: #111318; color: #fff; font: 500 14px system-ui, sans-serif; box-shadow: 0 8px 30px rgb(0 0 0 / 0.35); }
				button { font: inherit; color: #06150e; background: #34b27b; border: 0; border-radius: 8px; padding: 7px 12px; cursor: pointer; white-space: nowrap; }
			</style>
			<div role="alert">
				<span>ClipKeep couldn't read the blurs you saved for this site, so everything is blurred. Reload to try again.</span>
				<button>Show the page</button>
			</div>`;
		notice.shadowRoot.querySelector("button").onclick = () => {
			notice.remove();
			applyRules();
		};
		document.documentElement.append(notice);
	}

	// Acting before the saved blurs are read would replace them.
	const ready = readRules().then((stored) => {
		setRules(stored);
		// After an update, the copy from before it stays in open pages but no longer hears about
		// changes, so what it blurred could never be cleared. This one has the same rules by now.
		for (const other of document.querySelectorAll("style")) {
			if (other !== style && other.textContent.includes(BLUR)) other.textContent = "";
		}
	}, hideEverything);

	chrome.runtime.onMessage.addListener((message, _sender, reply) => {
		ready.then(() => {
			if (message.type === "pick") startPicking();
			if (message.type === "stop") stopPicking();
			if (message.type === "state" && window === window.top) {
				reply({ host: HOST, count: rules.selectors.length, emails: rules.emails });
			}
			// Another site embedded in this page follows along, but what it has saved stays as it is.
			const change = message.host === HOST ? save : setRules;
			if (message.type === "emails") change({ ...rules, emails: message.on });
			if (message.type === "clear") change(EMPTY);
		});
		return message.type === "state" && window === window.top;
	});
	// Another tab or frame of the same site changed something.
	chrome.storage.onChanged.addListener((changes) => {
		const next = changes[KEY]?.newValue;
		if (next && JSON.stringify(next) !== JSON.stringify(rules)) setRules(next);
	});

	// While the page is still loading, show nothing until the rules are here.
	const early = document.readyState === "loading";
	if (early) {
		style.textContent = "html { visibility: hidden !important; }";
		attachStyle();
	}
})();
