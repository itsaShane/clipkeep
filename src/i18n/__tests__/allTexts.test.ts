import { describe, expect, it } from "vitest";
import { getAvailableLocales } from "../loader";

type Texts = Record<string, unknown>;
const files = import.meta.glob<Texts>("../locales/*/*.json", { eager: true, import: "default" });
const sources = import.meta.glob<string>(
	["../../**/*.{ts,tsx}", "../../../electron/**/*.ts", "!../../**/*.test.*"],
	{ eager: true, import: "default", query: "?raw" },
);

/** All texts of a language, by namespace and key. */
function textsOf(locale: string) {
	const found = new Map<string, string>();
	const walk = (value: unknown, key: string) => {
		if (typeof value === "string") found.set(key, value);
		else for (const [name, part] of Object.entries(value as Texts)) walk(part, `${key}.${name}`);
	};
	for (const [path, texts] of Object.entries(files)) {
		const [folder, file] = path.split("/").slice(-2);
		if (folder === locale) walk(texts, file.replace(".json", ""));
	}
	return found;
}
const english = textsOf("en");
const blanks = (text = "") => [...new Set(text.match(/\{\{\w+\}\}/g))].sort();

describe("the texts of the app", () => {
	it.each(
		getAvailableLocales(),
	)("are all there in %s, with the same blanks to fill in", (locale) => {
		const own = textsOf(locale);
		expect([...own.keys()].sort()).toEqual([...english.keys()].sort());
		const different = [...english].filter(
			([key, text]) => `${blanks(own.get(key))}` !== `${blanks(text)}`,
		);
		expect(different.map(([key]) => key)).toEqual([]);
	});

	it("have every key that the code asks for", () => {
		const missing: string[] = [];
		const ask = (path: string, namespaces: string[], key: string) => {
			if (key.includes("$")) return;
			if (!namespaces.some((name) => english.has(`${name}.${key}`)))
				missing.push(`${path}: ${key}`);
		};
		for (const [path, code] of Object.entries(sources)) {
			const scopes = new Map<string, string[]>();
			for (const [, name, namespace] of code.matchAll(/const (\w+) = useScopedT\("(\w+)"\)/g)) {
				scopes.set(name, [...(scopes.get(name) ?? []), namespace]);
			}
			for (const [name, namespaces] of scopes) {
				for (const [, , key] of code.matchAll(
					new RegExp(`(?<![\\w.])${name}\\(\\s*(["\`])([^"\`]+)\\1`, "g"),
				)) {
					ask(path, namespaces, key);
				}
			}
			for (const [, key] of code.matchAll(/(?<![\w.])(?:say|new SaidError)\(\s*"([^"]+)"/g)) {
				ask(path, ["clipkeep"], key);
			}
			for (const [, namespace, key] of code.matchAll(/mainT\(\s*"(\w+)",\s*"([^"]+)"/g)) {
				ask(path, [namespace], key);
			}
		}
		expect(Object.keys(sources).length).toBeGreaterThan(100);
		expect(missing).toEqual([]);
	});
});
