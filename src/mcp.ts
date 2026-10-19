import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpAgent } from "agents/mcp";
import { z } from "zod";
import type { Props } from "./app";
import { EtsyClient, EtsyError, publicRequest } from "./etsy";
import { base64, getUpload, newId, putUpload, signUploadToken } from "./uploads";

const INSTRUCTIONS = `Creates Etsy DRAFT listings for digital downloads in the user's shop.

Workflow:
1. Call get_upload_link and give the user the link. On that page they add their download file(s) and the app renders listing mockup photos from them.
2. When the user says they're done, call get_upload to see the design and file details.
3. Write the listing: title, description, up to 13 tags. Call search_categories to pick a taxonomy_id (e.g. "digital prints", "planners"). Ask the user for the price if they haven't given one.
4. Show the user the title, description, tags, category and price, and get a clear OK, then call create_draft_listing.
Listings are only ever created as drafts; the user reviews and publishes them on Etsy (publishing costs a $0.20 listing fee).

Etsy rules: title max 140 characters, letters/numbers/punctuation only, and the characters % : & + at most once each. Tags: max 13, each max 20 characters, only letters, numbers, spaces, - and '. Don't claim the item is physical or ships; buyers download it after purchase.`;

const TITLE_BAD = /[^\p{L}\p{Nd}\p{P}\p{Sm}\p{Zs}™©®]/u;
const TAG_BAD = /[^\p{L}\p{Nd}\p{Zs}\-'™©®]/u;
const WORD_BAD = /[^\p{L}\p{Nd}\p{Zs}]/u;

function validateListingText(title?: string, tags?: string[], materials?: string[], styles?: string[]): string[] {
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

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (t: string) => ({ content: [{ type: "text" as const, text: t }], isError: true });

function editorUrl(listingId: number) {
	return `https://www.etsy.com/your/shops/me/listing-editor/edit/${listingId}`;
}

type TaxonomyNode = { id: number; name: string; children?: TaxonomyNode[] };

export class EtsyMCP extends McpAgent<Env, Record<string, never>, Props> {
	server = new McpServer({ name: "Etsy Listings", version: "1.0.0" }, { instructions: INSTRUCTIONS });

	private get etsy() {
		return new EtsyClient(this.env, this.props!.userId);
	}

	private async guard<T>(fn: () => Promise<T>) {
		try {
			return await fn();
		} catch (e) {
			if (e instanceof EtsyError) return fail(e.message);
			throw e;
		}
	}

	async init() {
		this.server.registerTool(
			"get_shop",
			{
				description: "Shop name, currency and shop sections (for shop_section_id).",
				inputSchema: {},
				annotations: { readOnlyHint: true },
			},
			async () =>
				this.guard(async () => {
					const { shopId } = this.props!;
					const [shop, sections] = await Promise.all([
						this.etsy.request(`GET`, `/shops/${shopId}`),
						this.etsy.request(`GET`, `/shops/${shopId}/sections`),
					]);
					return text(
						JSON.stringify(
							{
								shop_id: shopId,
								shop_name: shop.shop_name,
								currency: shop.currency_code,
								url: shop.url,
								sections: (sections.results ?? []).map((s: any) => ({
									shop_section_id: s.shop_section_id,
									title: s.title,
								})),
							},
							null,
							2,
						),
					);
				}),
		);

		this.server.registerTool(
			"get_upload_link",
			{
				description:
					"Create a link where the user uploads their digital download file(s) (up to 5, 20MB each). The page renders listing mockup photos from the design in the browser. Give the user the link, then call get_upload once they say they're done.",
				inputSchema: {},
			},
			async () => {
				const id = newId();
				await putUpload(this.env, {
					id,
					userId: this.props!.userId,
					createdAt: Date.now(),
					status: "pending",
					files: [],
					mockups: [],
				});
				const token = await signUploadToken(this.env, id);
				const origin = (this.env.PUBLIC_URL || "http://localhost:8788").replace(/\/+$/, "");
				return text(
					`Upload link (valid 24 hours): ${origin}/upload.html#${token}\nupload_id: ${id}\nAsk the user to open it, add their files, pick the mockups, and click Upload.`,
				);
			},
		);

		this.server.registerTool(
			"get_upload",
			{
				description:
					"See an upload: the file names/sizes, which mockup photos were made, the user's notes, and a preview image of the design so you can write the listing.",
				inputSchema: { upload_id: z.string() },
				annotations: { readOnlyHint: true },
			},
			async ({ upload_id }) => {
				const rec = await getUpload(this.env, upload_id);
				if (!rec || rec.userId !== this.props!.userId) return fail("No upload with that id.");
				if (rec.status === "pending") {
					return fail("The user hasn't finished this upload yet. Ask them to click Upload on the page, then try again.");
				}
				const info = {
					upload_id: rec.id,
					status: rec.status,
					files: rec.files.map((f) => ({ name: f.name, size_kb: Math.round(f.size / 1024), type: f.type })),
					mockup_photos_in_order: rec.mockups.map((m) => m.label),
					user_notes: rec.notes ?? "",
					already_used_for_listings: rec.listingIds ?? [],
				};
				const content: any[] = [{ type: "text", text: JSON.stringify(info, null, 2) }];
				if (rec.preview) {
					const obj = await this.env.FILES.get(rec.preview.key);
					if (obj) content.push({ type: "image", data: base64(await obj.arrayBuffer()), mimeType: "image/jpeg" });
				}
				return { content };
			},
		);

		this.server.registerTool(
			"search_categories",
			{
				description:
					"Search Etsy's seller categories (taxonomy) by keyword, e.g. 'digital prints', 'planners', 'clip art'. Returns taxonomy_id values for create_draft_listing.",
				inputSchema: { query: z.string().min(2) },
				annotations: { readOnlyHint: true },
			},
			async ({ query }) =>
				this.guard(async () => {
					const all = await this.taxonomy();
					const words = query.toLowerCase().split(/\s+/).filter(Boolean);
					const scored = all
						.map((n) => {
							const hay = n.path.toLowerCase();
							const leaf = n.path.split(" > ").pop()!.toLowerCase();
							let score = 0;
							for (const w of words) {
								if (leaf.includes(w)) score += 3;
								else if (hay.includes(w)) score += 1;
								else return { n, score: -1 };
							}
							return { n, score: score - n.path.split(" > ").length * 0.1 };
						})
						.filter((x) => x.score > 0)
						.sort((a, b) => b.score - a.score)
						.slice(0, 15);
					if (!scored.length) return text("No categories matched. Try a broader word.");
					return text(scored.map((x) => `${x.n.id}: ${x.n.path}`).join("\n"));
				}),
		);

		this.server.registerTool(
			"create_draft_listing",
			{
				description:
					"Create a DRAFT digital-download listing from an upload: sets the text, uploads the mockup photos in order, and attaches the download files. Only call after the user has approved the title, description, tags, category and price. Returns the Etsy editor link.",
				inputSchema: {
					upload_id: z.string(),
					title: z.string().min(1).max(140),
					description: z.string().min(1),
					tags: z.array(z.string().min(1).max(20)).max(13),
					price: z.number().positive().describe("In the shop's currency"),
					taxonomy_id: z.number().int().positive(),
					quantity: z.number().int().min(1).max(999).default(999),
					who_made: z.enum(["i_did", "someone_else", "collective"]).default("i_did"),
					when_made: z.string().default("made_to_order"),
					shop_section_id: z.number().int().positive().optional(),
					materials: z.array(z.string()).max(13).optional(),
					styles: z.array(z.string().max(45)).max(2).optional(),
					image_alt_texts: z
						.array(z.string().max(500))
						.optional()
						.describe("Alt text for each mockup photo, in the same order as mockup_photos_in_order"),
				},
			},
			async (a) =>
				this.guard(async () => {
					const rec = await getUpload(this.env, a.upload_id);
					if (!rec || rec.userId !== this.props!.userId) return fail("No upload with that id.");
					if (rec.status === "pending") return fail("The user hasn't finished this upload yet.");
					if (rec.status === "used") {
						return fail(`This upload was already used for listing ${rec.listingIds?.join(", ")}. Get a new upload link.`);
					}
					const problems = validateListingText(a.title, a.tags, a.materials, a.styles);
					if (problems.length) return fail(`Fix these and try again:\n- ${problems.join("\n- ")}`);

					const { shopId } = this.props!;
					const listing = await this.etsy.request<{ listing_id: number }>("POST", `/shops/${shopId}/listings`, {
						form: {
							type: "download",
							quantity: a.quantity,
							title: a.title,
							description: a.description,
							price: a.price,
							who_made: a.who_made,
							when_made: a.when_made,
							is_supply: false,
							taxonomy_id: a.taxonomy_id,
							tags: a.tags.length ? a.tags.join(",") : undefined,
							shop_section_id: a.shop_section_id,
							materials: a.materials?.length ? a.materials.join(",") : undefined,
							styles: a.styles?.length ? a.styles.join(",") : undefined,
						},
					});
					const listingId = listing.listing_id;
					const done: string[] = [`Draft listing ${listingId} created.`];

					try {
						for (const [i, m] of rec.mockups.entries()) {
							const obj = await this.env.FILES.get(m.key);
							if (!obj) throw new Error(`Mockup ${m.label} is missing from storage`);
							const fd = new FormData();
							fd.append("image", new File([await obj.arrayBuffer()], m.name, { type: "image/jpeg" }));
							fd.append("rank", String(i + 1));
							const alt = a.image_alt_texts?.[i];
							if (alt) fd.append("alt_text", alt);
							await this.etsy.request("POST", `/shops/${shopId}/listings/${listingId}/images`, { multipart: fd });
						}
						done.push(`${rec.mockups.length} photo(s) uploaded.`);

						for (const [i, f] of rec.files.entries()) {
							const obj = await this.env.FILES.get(f.key);
							if (!obj) throw new Error(`File ${f.name} is missing from storage`);
							const fd = new FormData();
							fd.append("file", new File([await obj.arrayBuffer()], f.name, { type: f.type }));
							fd.append("name", f.name);
							fd.append("rank", String(i + 1));
							await this.etsy.request("POST", `/shops/${shopId}/listings/${listingId}/files`, { multipart: fd });
						}
						done.push(`${rec.files.length} download file(s) attached.`);
					} catch (e) {
						const why = e instanceof Error ? e.message : String(e);
						return fail(
							`${done.join(" ")}\nThen this step failed: ${why}\nThe draft exists but is incomplete: ${editorUrl(listingId)}\nYou can delete it with delete_draft_listing and try again, or finish it in Etsy.`,
						);
					}

					await putUpload(this.env, { ...rec, status: "used", listingIds: [...(rec.listingIds ?? []), listingId] });
					return text(
						`${done.join(" ")}\nReview and publish it here: ${editorUrl(listingId)}\nlisting_id: ${listingId}`,
					);
				}),
		);

		this.server.registerTool(
			"update_draft_listing",
			{
				description: "Change the title, description, tags, category, section, or quantity of a listing you created.",
				inputSchema: {
					listing_id: z.number().int().positive(),
					title: z.string().max(140).optional(),
					description: z.string().optional(),
					tags: z.array(z.string().max(20)).max(13).optional(),
					taxonomy_id: z.number().int().positive().optional(),
					shop_section_id: z.number().int().positive().optional(),
				},
			},
			async (a) =>
				this.guard(async () => {
					const problems = validateListingText(a.title, a.tags);
					if (problems.length) return fail(`Fix these and try again:\n- ${problems.join("\n- ")}`);
					const { shopId } = this.props!;
					await this.etsy.request("PATCH", `/shops/${shopId}/listings/${a.listing_id}`, {
						form: {
							title: a.title,
							description: a.description,
							tags: a.tags ? a.tags.join(",") : undefined,
							taxonomy_id: a.taxonomy_id,
							shop_section_id: a.shop_section_id,
						},
					});
					return text(`Updated listing ${a.listing_id}: ${editorUrl(a.listing_id)}`);
				}),
		);

		this.server.registerTool(
			"list_draft_listings",
			{
				description: "List the shop's draft listings, newest first.",
				inputSchema: { limit: z.number().int().min(1).max(100).default(25) },
				annotations: { readOnlyHint: true },
			},
			async ({ limit }) =>
				this.guard(async () => {
					const res = await this.etsy.request("GET", `/shops/${this.props!.shopId}/listings`, {
						query: { state: "draft", limit },
					});
					const rows = (res.results ?? []).map(
						(l: any) => `${l.listing_id}: ${l.title} (${l.price?.amount / l.price?.divisor} ${l.price?.currency_code})`,
					);
					return text(rows.length ? rows.join("\n") : "No draft listings.");
				}),
		);

		this.server.registerTool(
			"delete_draft_listing",
			{
				description:
					"Permanently delete a listing that is still a DRAFT (refuses anything else). Confirm with the user first.",
				inputSchema: { listing_id: z.number().int().positive() },
				annotations: { destructiveHint: true },
			},
			async ({ listing_id }) =>
				this.guard(async () => {
					const listing = await this.etsy.request("GET", `/listings/${listing_id}`);
					if (listing.shop_id !== this.props!.shopId) return fail("That listing isn't in your shop.");
					if (listing.state !== "draft") return fail(`Listing ${listing_id} is ${listing.state}, not a draft. Not deleted.`);
					await this.etsy.request("DELETE", `/listings/${listing_id}`);
					return text(`Deleted draft ${listing_id} ("${listing.title}").`);
				}),
		);
	}

	private async taxonomy(): Promise<{ id: number; path: string }[]> {
		const cached = await this.env.OAUTH_KV.get("cache:taxonomy", "json");
		if (cached) return cached as { id: number; path: string }[];
		const res = await publicRequest<{ results: TaxonomyNode[] }>(this.env, "/seller-taxonomy/nodes");
		const out: { id: number; path: string }[] = [];
		const walk = (nodes: TaxonomyNode[], prefix: string) => {
			for (const n of nodes) {
				const path = prefix ? `${prefix} > ${n.name}` : n.name;
				out.push({ id: n.id, path });
				if (n.children?.length) walk(n.children, path);
			}
		};
		walk(res.results, "");
		await this.env.OAUTH_KV.put("cache:taxonomy", JSON.stringify(out), { expirationTtl: 60 * 60 * 24 * 7 });
		return out;
	}
}
