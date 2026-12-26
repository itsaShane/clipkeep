// Lightweight i18n for the Electron main process.
// Uses the same JSON translation files as the renderer.

type Namespace = "clipkeep" | "common" | "dialogs" | "editor";
type MessageMap = Record<string, unknown>;
type Vars = Record<string, string | number>;

const files = import.meta.glob<MessageMap>(
	"../src/i18n/locales/*/{clipkeep,common,dialogs,editor}.json",
	{ eager: true, import: "default" },
);

const messages: Record<string, Partial<Record<Namespace, MessageMap>>> = {};
for (const [path, texts] of Object.entries(files)) {
	const [locale, file] = path.split("/").slice(-2);
	messages[locale] = { ...messages[locale], [file.replace(".json", "")]: texts };
}

let currentLocale = "en";

/** False when nothing changes. */
export function setMainLocale(locale: string): boolean {
	if (!messages[locale] || locale === currentLocale) return false;
	currentLocale = locale;
	return true;
}

export function getMainLocale(): string {
	return currentLocale;
}

function getMessageValue(obj: unknown, dotPath: string): string | undefined {
	const keys = dotPath.split(".");
	let current: unknown = obj;
	for (const key of keys) {
		if (current == null || typeof current !== "object") return undefined;
		current = (current as Record<string, unknown>)[key];
	}
	return typeof current === "string" ? current : undefined;
}

function interpolate(str: string, vars?: Vars): string {
	if (!vars) return str;
	return str.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(vars[key] ?? `{{${key}}}`));
}

function translate(locale: string, namespace: Namespace, key: string, vars?: Vars): string {
	const value =
		getMessageValue(messages[locale]?.[namespace], key) ??
		getMessageValue(messages.en?.[namespace], key);

	if (value == null) return `${namespace}.${key}`;
	return interpolate(value, vars);
}

/** The English of what was said in another language, because the problem log is in English. */
const english = new Map<string, string>();
export const inEnglish = (text: string): string => english.get(text) ?? text;

export function mainT(namespace: Namespace, key: string, vars?: Vars): string {
	const text = translate(currentLocale, namespace, key, vars);
	if (currentLocale !== "en") english.set(text, translate("en", namespace, key, vars));
	return text;
}

/** ClipKeep's own texts. */
export const say = (key: string, vars?: Vars): string => mainT("clipkeep", key, vars);

/** An error the person gets to read. The problem log keeps an English text of it, or the detail. */
export class SaidError extends Error {
	constructor(
		private readonly key: string,
		private readonly vars?: Vars,
		detail?: string,
	) {
		super(detail ?? translate("en", "clipkeep", key, vars));
	}
	said() {
		const text = say(this.key, this.vars);
		english.set(text, this.message);
		return text;
	}
}

/** What went wrong, in the language of the person where that is possible. */
export function errorText(error: unknown): string {
	if (error instanceof SaidError) return error.said();
	return error instanceof Error ? error.message : String(error);
}
