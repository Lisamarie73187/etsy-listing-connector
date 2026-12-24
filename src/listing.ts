/** Pure helpers for listing text and categories, with no I/O. */
import type { Listing, TaxonomyNode } from "./types";

const TITLE_BAD = /[^\p{L}\p{Nd}\p{P}\p{Sm}\p{Zs}™©®]/u;
const TAG_BAD = /[^\p{L}\p{Nd}\p{Zs}\-'™©®]/u;
const WORD_BAD = /[^\p{L}\p{Nd}\p{Zs}]/u;

/** Checks Etsy's text rules and returns a message for each one that's broken. */
export function validateListingText(title?: string, tags?: string[], materials?: string[], styles?: string[]): string[] {
	const problems: string[] = [];
	if (title !== undefined) {
		if (title.length > 140) problems.push(`Title is ${title.length} characters; the limit is 140.`);
		if (TITLE_BAD.test(title)) problems.push("Title has characters Etsy doesn't allow (emoji or symbols).");
		for (const ch of ["%", ":", "&", "+"]) {
			if (title.split(ch).length - 1 > 1) problems.push(`Title uses "${ch}" more than once.`);
		}
	}
	for (const t of tags ?? []) {
		if (t.length > 20) problems.push(`Tag "${t}" is ${t.length} characters; the limit is 20.`);
		if (TAG_BAD.test(t)) problems.push(`Tag "${t}" has characters Etsy doesn't allow.`);
	}
	if (tags && new Set(tags.map((t) => t.toLowerCase())).size !== tags.length) problems.push("Tags contain duplicates.");
	for (const m of [...(materials ?? []), ...(styles ?? [])]) {
		if (WORD_BAD.test(m)) problems.push(`"${m}" may only contain letters, numbers and spaces.`);
	}
	return problems;
}

export type Category = { id: number; path: string };

export function flattenTaxonomy(nodes: TaxonomyNode[], prefix = ""): Category[] {
	return nodes.flatMap((n) => {
		const path = prefix ? `${prefix} > ${n.name}` : n.name;
		return [{ id: n.id, path }, ...flattenTaxonomy(n.children ?? [], path)];
	});
}

/** Every word must appear; matches in the category's own name and shallower paths rank higher. */
export function searchCategories(all: Category[], query: string, limit = 15): Category[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return [];
	return all
		.flatMap((category) => {
			const parts = category.path.toLowerCase().split(" > ");
			const path = parts.join(" > ");
			const leaf = parts[parts.length - 1];
			if (!words.every((w) => path.includes(w))) return [];
			const score = words.reduce((sum, w) => sum + (leaf.includes(w) ? 3 : 1), 0) - parts.length * 0.1;
			return [{ category, score }];
		})
		.sort((a, b) => b.score - a.score)
		.slice(0, limit)
		.map((x) => x.category);
}

export function describeListing(l: Listing): string {
	const price = l.price ? ` (${l.price.amount / l.price.divisor} ${l.price.currency_code})` : "";
	return `${l.listing_id}: ${l.title}${price}`;
}

export function editorUrl(listingId: number) {
	return `https://www.etsy.com/your/shops/me/listing-editor/edit/${listingId}`;
}
