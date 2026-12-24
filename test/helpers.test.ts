import { describe, expect, it } from "vitest";
import { describeFile, wrapText } from "../public/helpers.js";

// Every character is 10 units wide.
const ctx = { measureText: (t: string) => ({ width: t.length * 10 }) };

describe("upload page helpers", () => {
	it("turns a file name into a readable line", () => {
		expect(describeFile("Wonder_in_the_Wild_A4.pdf")).toBe("Wonder in the Wild A4 (PDF)");
	});

	it("wraps between words", () => {
		expect(wrapText(ctx, "one two three", 70)).toEqual(["one two", "three"]);
	});

	it("breaks a word that is wider than the line", () => {
		expect(wrapText(ctx, "a Coloring_Book_A4", 80)).toEqual(["a", "Coloring", "_Book_A4"]);
	});
});
