const $ = (id) => document.getElementById(id);

async function start() {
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

start();
