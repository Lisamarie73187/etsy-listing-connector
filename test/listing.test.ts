import { describe, expect, it } from "vitest";
import { describeListing, flattenTaxonomy, searchCategories, validateListingText } from "../src/listing";

describe("validateListingText", () => {
	it("accepts text that follows Etsy's rules", () => {
		expect(validateListingText("Wonder in the Wild: A Coloring Book & More", ["coloring book", "kid's gift"])).toEqual([]);
	});

	it("rejects long titles, emoji and repeated special characters", () => {
		expect(validateListingText("a".repeat(141))[0]).toContain("141 characters");
		expect(validateListingText("Flowers 🌸")).toHaveLength(1);
		expect(validateListingText("A & B & C")).toEqual(['Title uses "&" more than once.']);
	});

	it("rejects long, symbolic and duplicate tags", () => {
		expect(validateListingText(undefined, ["x".repeat(21)])).toHaveLength(1);
		expect(validateListingText(undefined, ["50% off"])).toHaveLength(1);
		expect(validateListingText(undefined, ["Art", "art"])).toEqual(["Tags contain duplicates."]);
	});

	it("limits materials and styles to letters, numbers and spaces", () => {
		expect(validateListingText(undefined, undefined, ["card-stock"], ["boho"])).toHaveLength(1);
	});
});

describe("categories", () => {
	const all = flattenTaxonomy([
		{ id: 1, name: "Art & Collectibles", children: [{ id: 2, name: "Prints", children: [{ id: 3, name: "Digital Prints" }] }] },
		{ id: 4, name: "Books", children: [{ id: 5, name: "Coloring Books" }] },
	]);

	it("builds full paths", () => {
		expect(all.find((c) => c.id === 3)?.path).toBe("Art & Collectibles > Prints > Digital Prints");
	});

	it("requires every word and ranks name matches first", () => {
		expect(searchCategories(all, "digital prints").map((c) => c.id)).toEqual([3]);
		expect(searchCategories(all, "prints")[0].id).toBe(2);
		expect(searchCategories(all, "prints wool")).toEqual([]);
		expect(searchCategories(all, "   ")).toEqual([]);
	});
});

describe("describeListing", () => {
	it("copes with a listing that has no price", () => {
		expect(describeListing({ listing_id: 7, shop_id: 1, state: "draft", title: "Print" })).toBe("7: Print");
	});
});
