// Sites you allow keep their blurs through reloads and new pages. Everywhere else the
// extension can only touch a tab after you click its button there.
async function syncAllowedSites() {
	const { origins = [] } = await chrome.permissions.getAll();
	const existing = await chrome.scripting.getRegisteredContentScripts({ ids: ["blur"] });
	if (existing.length > 0) await chrome.scripting.unregisterContentScripts({ ids: ["blur"] });
	if (origins.length === 0) return;
	await chrome.scripting.registerContentScripts([
		{
			id: "blur",
			matches: origins,
			js: ["content.js"],
			runAt: "document_start",
			allFrames: true,
			// Frames that a page fills in itself have no address to match.
			matchOriginAsFallback: true,
		},
	]);
}

// One at a time: two quick permission changes must not register the script twice.
let queue = Promise.resolve();
const sync = () => {
	queue = queue.then(syncAllowedSites).catch(console.error);
};
const cover = (tabId) =>
	chrome.scripting
		.executeScript({ target: { tabId, allFrames: true }, files: ["content.js"] })
		.catch(() => undefined);
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
	sync();
	if (reason !== "update") return;
	// Pages that are open still run the copy from before, which no longer hears about changes.
	const { origins = [] } = await chrome.permissions.getAll();
	if (origins.length === 0) return;
	for (const { id } of await chrome.tabs.query({ url: origins })) if (id) void cover(id);
});
chrome.runtime.onStartup.addListener(sync);
chrome.permissions.onAdded.addListener(sync);
chrome.permissions.onRemoved.addListener(sync);

chrome.commands.onCommand.addListener(async (command, tab) => {
	if (command !== "pick" || !tab?.id) return;
	try {
		await chrome.scripting.executeScript({
			target: { tabId: tab.id, allFrames: true },
			files: ["content.js"],
		});
		await chrome.tabs.sendMessage(tab.id, { type: "pick" });
	} catch {
		// Browser pages such as the settings and the web store can't be changed by extensions.
	}
});

// The popup's capture buttons go through here, because the popup can close before the app answers.
const NOT_FOUND =
	"These buttons need the ClipKeep app, version 0.1.5 or newer. Install it, open it once, then click the ClipKeep icon here again.";
chrome.runtime.onMessage.addListener((message, sender, respond) => {
	// One frame of a page has something for all of them, such as that choosing is done.
	if (message.type === "frames" && sender.tab) {
		chrome.tabs.sendMessage(sender.tab.id, message.message).catch(() => undefined);
		return;
	}
	if (message.type === "cover" && sender.tab) {
		void cover(sender.tab.id);
		return;
	}
	// Only the popup may ask, never the part of the extension that runs inside web pages.
	if (message.type !== "app" || sender.url !== chrome.runtime.getURL("popup.html")) return;
	chrome.runtime
		.sendNativeMessage("com.clipkeep.app", {
			action: message.action,
			version: chrome.runtime.getManifest().version,
		})
		.catch(({ message: reason }) => ({
			success: false,
			unreachable: true,
			error: /not found|forbidden/i.test(reason)
				? NOT_FOUND
				: `ClipKeep couldn't be reached. (${reason})`,
		}))
		.then(respond);
	return true;
});
