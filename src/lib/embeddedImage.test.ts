import { expect, it } from "vitest";
import { isEmbeddedImage } from "./embeddedImage";

it("accepts only a whole picture inside the address", () => {
	expect(isEmbeddedImage("data:image/png;base64,iVBORw0KGgo=")).toBe(true);
	expect(isEmbeddedImage(`data:image/jpeg;base64,${"A".repeat(20_000_000)}`)).toBe(true);
	for (const value of [
		undefined,
		"",
		"data:image/png;base64,",
		"data:image/svg+xml;base64,AAAA",
		"data:text/html;base64,AAAA",
		'data:image/png;base64,AAAA") , url("https://example.com/a.png',
		"https://example.com/a.png",
	]) {
		expect(isEmbeddedImage(value)).toBe(false);
	}
});
