import "./clipkeep/reportErrors";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App.tsx";
import { I18nProvider } from "./contexts/I18nContext";
import "./index.css";

const windowType = new URLSearchParams(window.location.search).get("windowType") || "";
if (
	windowType === "hud-overlay" ||
	windowType === "source-selector" ||
	windowType === "countdown-overlay"
) {
	document.body.style.background = "transparent";
	document.documentElement.style.background = "transparent";
	document.getElementById("root")?.style.setProperty("background", "transparent");
}

/**
 * Chromium sometimes starts a new window without its video encoder, and it only turns up after a
 * reload. Without it every export fails, so check before the editor opens.
 */
const RELOADED_FOR_ENCODER = "clipkeep-reloaded-for-encoder";
if (
	windowType === "editor" &&
	typeof VideoEncoder === "undefined" &&
	!sessionStorage.getItem(RELOADED_FOR_ENCODER)
) {
	sessionStorage.setItem(RELOADED_FOR_ENCODER, "1");
	window.location.reload();
}

ReactDOM.createRoot(document.getElementById("root")!).render(
	<React.StrictMode>
		<I18nProvider>
			<App />
		</I18nProvider>
	</React.StrictMode>,
);
