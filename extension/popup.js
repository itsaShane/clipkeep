const $ = (id) => document.getElementById(id);

/** Recording and screenshots are done by the installed app. This only asks it to begin. */
async function startCaptures() {
	const buttons = document.querySelectorAll("[data-action]");
	const ask = (action) => chrome.runtime.sendMessage({ type: "app", action });
	const say = (text) => {
		$("message").textContent = text;
		$("message").hidden = !text;
	};
	const show = (state) => {
		const running = state === "recording" || state === "starting";
		$("captures").hidden = running;
		$("stop").hidden = !running;
		$("stop").textContent = state === "starting" ? "Cancel" : "Stop recording";
	};
	const failed = ({ error, state, unreachable }) => {
		say(error);
		if (state) show(state);
		// Greyed out while there is no app to press them for. Opening this again checks afresh.
		for (const button of buttons) button.disabled = unreachable === true;
	};
	const press = async ({ currentTarget }) => {
		for (const button of buttons) button.disabled = true;
		say("");
		// Opening the app takes a few seconds the first time.
		const slow = setTimeout(() => say("Opening ClipKeep…"), 700);
		const reply = await ask(currentTarget.dataset.action);
		clearTimeout(slow);
		if (reply.success) {
			// Closes straight away, so that it isn't in the picture.
			window.close();
			return;
		}
		failed(reply);
	};
	for (const button of buttons) button.onclick = press;
	const status = await ask("status");
	if (status.success) show(status.state);
	else failed(status);
}

async function startBlur() {
	const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
	const send = (message) => chrome.tabs.sendMessage(tab.id, message);
	let state;
	try {
		await chrome.scripting.executeScript({
			target: { tabId: tab.id, allFrames: true },
			files: ["content.js"],
		});
		// The page may need a moment to read its saved blurs.
		await new Promise((resolve) => setTimeout(resolve, 60));
		state = await send({ type: "state" });
	} catch {
		$("controls").hidden = true;
		$("blocked").hidden = false;
		return;
	}

	const { protocol, hostname } = new URL(tab.url);
	const site = { origins: [`${protocol}//${hostname}/*`] };
	$("title").textContent =
		state.count > 0 ? `${state.count} blurred on this site` : "Blur before you record";
	$("clear").hidden = state.count === 0 && !state.emails;
	$("emails").checked = state.emails;
	$("keep").checked = await chrome.permissions.contains(site);

	$("pick").onclick = async () => {
		await send({ type: "pick" });
		window.close();
	};
	$("emails").onchange = (event) =>
		send({ type: "emails", on: event.target.checked, host: state.host });
	$("clear").onclick = async () => {
		await send({ type: "clear", host: state.host });
		window.close();
	};
	$("keep").onchange = async (event) => {
		// The browser asks to confirm, and background.js picks up the answer even if this closes.
		const done = event.target.checked
			? await chrome.permissions.request(site)
			: await chrome.permissions.remove(site);
		if (!done) event.target.checked = !event.target.checked;
	};
}

/** ClipKeep replaces these files when it updates. The browser picks them up when it restarts. */
async function offerUpdate() {
	const onDisk = await (await fetch(chrome.runtime.getURL("manifest.json"))).json();
	if (onDisk.version === chrome.runtime.getManifest().version) return;
	$("update").hidden = false;
	$("update").querySelector("button").onclick = () => chrome.runtime.reload();
}

startCaptures();
startBlur();
offerUpdate();
