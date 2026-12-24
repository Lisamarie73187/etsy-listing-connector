/** Identity stored in the MCP grant and handed to every tool call. */
export type Props = { userId: string; shopId: number; shopName: string };

export type Shop = { shop_name: string; currency_code: string; url: string };
export type ShopSections = { results?: { shop_section_id: number; title: string }[] };
export type Listing = {
	listing_id: number;
	shop_id: number;
	state: string;
	title: string;
	price?: { amount: number; divisor: number; currency_code: string };
};
export type ListingPage = { results?: Listing[] };
export type TaxonomyResponse = { results: TaxonomyNode[] };
export type TaxonomyNode = { id: number; name: string; children?: TaxonomyNode[] };
