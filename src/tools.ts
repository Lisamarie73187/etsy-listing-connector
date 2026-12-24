/** The tools Claude can call. */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { createDraft, deleteDraft, updateDraft, type Outcome } from "./drafts";
import { base64 } from "./encoding";
import { EtsyClient, EtsyError, publicRequest } from "./etsy";
import {
	describeListing,
	flattenTaxonomy,
	searchCategories,
	validateListingText,
	type Category,
} from "./listing";
import type { ListingPage, Props, Shop, ShopSections, TaxonomyResponse } from "./types";
import { newId, signUploadToken, uploadStore } from "./uploads";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (t: string) => ({ content: [{ type: "text" as const, text: t }], isError: true });

const reply = (o: Outcome) => (o.ok ? text(o.message) : fail(o.message));
const invalid = (problems: string[]) => fail(`Fix these and try again:\n- ${problems.join("\n- ")}`);

async function guard<T>(fn: () => Promise<T>) {
	try {
		return await fn();
	} catch (e) {
		if (e instanceof EtsyError) return fail(e.message);
		throw e;
	}
}

async function taxonomy(env: Env): Promise<Category[]> {
	const cached = await env.OAUTH_KV.get<Category[]>("cache:taxonomy", "json");
	if (cached) return cached;
	const res = await publicRequest<TaxonomyResponse>(env, "/seller-taxonomy/nodes");
	const out = flattenTaxonomy(res.results);
	await env.OAUTH_KV.put("cache:taxonomy", JSON.stringify(out), { expirationTtl: 60 * 60 * 24 * 7 });
	return out;
}

export function registerTools(server: McpServer, env: Env, props: Props) {
	const etsy = () => new EtsyClient(env, props.userId);

	server.registerTool(
		"get_shop",
		{
			description: "Shop name, currency and shop sections (for shop_section_id).",
			inputSchema: {},
			annotations: { readOnlyHint: true },
		},
		async () =>
			guard(async () => {
				const { shopId } = props;
				const [shop, sections] = await Promise.all([
					etsy().request<Shop>("GET", `/shops/${shopId}`),
					etsy().request<ShopSections>("GET", `/shops/${shopId}/sections`),
				]);
				return text(
					JSON.stringify(
						{
							shop_id: shopId,
							shop_name: shop.shop_name,
							currency: shop.currency_code,
							url: shop.url,
							sections: (sections.results ?? []).map((s) => ({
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

	server.registerTool(
		"get_upload_link",
		{
			description:
				"Create a link where the user uploads their digital download file(s) (up to 5, 20MB each). The page renders listing mockup photos from the design in the browser. Give the user the link, then call get_upload once they say they're done.",
			inputSchema: {},
		},
		async () => {
			const id = newId();
			await uploadStore(env, id).create({
				id,
				userId: props.userId,
				createdAt: Date.now(),
				status: "pending",
				files: [],
				mockups: [],
			});
			const token = await signUploadToken(env, id);
			const origin = (env.PUBLIC_URL || "http://localhost:8788").replace(/\/+$/, "");
			return text(
				`Upload link (valid 24 hours): ${origin}/upload.html#${token}\nupload_id: ${id}\nAsk the user to open it, add their files, pick the mockups, and click Upload.`,
			);
		},
	);

	server.registerTool(
		"get_upload",
		{
			description:
				"See an upload: the file names/sizes, which mockup photos were made, the user's notes, and a preview image of the design so you can write the listing.",
			inputSchema: { upload_id: z.string().min(1) },
			annotations: { readOnlyHint: true },
		},
		async ({ upload_id }) => {
			const rec = await uploadStore(env, upload_id).get();
			if (!rec || rec.userId !== props.userId) return fail("No upload with that id.");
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
			const content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] = [
				{ type: "text", text: JSON.stringify(info, null, 2) },
			];
			if (rec.preview) {
				const obj = await env.FILES.get(rec.preview.key);
				if (obj) content.push({ type: "image", data: base64(await obj.arrayBuffer()), mimeType: "image/jpeg" });
			}
			return { content };
		},
	);

	server.registerTool(
		"search_categories",
		{
			description:
				"Search Etsy's seller categories (taxonomy) by keyword, e.g. 'digital prints', 'planners', 'clip art'. Returns taxonomy_id values for create_draft_listing.",
			inputSchema: { query: z.string().min(2) },
			annotations: { readOnlyHint: true },
		},
		async ({ query }) =>
			guard(async () => {
				const found = searchCategories(await taxonomy(env), query);
				if (!found.length) return text("No categories matched. Try a broader word.");
				return text(found.map((c) => `${c.id}: ${c.path}`).join("\n"));
			}),
	);

	server.registerTool(
		"create_draft_listing",
		{
			description:
				"Create a DRAFT digital-download listing from an upload: sets the text, uploads the mockup photos in order, and attaches the download files. Only call after the user has approved the title, description, tags, category and price. Returns the Etsy editor link.",
			inputSchema: {
				upload_id: z.string().min(1),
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
			guard(async () => {
				const store = uploadStore(env, a.upload_id);
				const rec = await store.get();
				if (!rec || rec.userId !== props.userId) return fail("No upload with that id.");
				if (rec.status === "pending") return fail("The user hasn't finished this upload yet.");
				if (rec.status === "used") {
					return fail(`This upload was already used for listing ${rec.listingIds?.join(", ")}. Get a new upload link.`);
				}
				const problems = validateListingText(a.title, a.tags, a.materials, a.styles);
				if (problems.length) return invalid(problems);
				if (!(await store.claim())) return fail("A listing is already being created from this upload.");

				let outcome;
				try {
					outcome = await createDraft(etsy(), env.FILES, props.shopId, rec, a);
				} catch (e) {
					await store.release();
					throw e;
				}
				if (outcome.listingId) await store.complete(outcome.listingId);
				else await store.release();
				return reply(outcome);
			}),
	);

	server.registerTool(
		"update_draft_listing",
		{
			description: "Change the title, description, tags, category or section of a DRAFT listing (refuses anything else).",
			inputSchema: {
				listing_id: z.number().int().positive(),
				title: z.string().min(1).max(140).optional(),
				description: z.string().optional(),
				tags: z.array(z.string().max(20)).max(13).optional(),
				taxonomy_id: z.number().int().positive().optional(),
				shop_section_id: z.number().int().positive().optional(),
			},
		},
		async ({ listing_id, ...changes }) =>
			guard(async () => {
				const problems = validateListingText(changes.title, changes.tags);
				if (problems.length) return invalid(problems);
				return reply(await updateDraft(etsy(), props.shopId, listing_id, changes));
			}),
	);

	server.registerTool(
		"list_draft_listings",
		{
			description: "List the shop's draft listings, newest first.",
			inputSchema: { limit: z.number().int().min(1).max(100).default(25) },
			annotations: { readOnlyHint: true },
		},
		async ({ limit }) =>
			guard(async () => {
				const res = await etsy().request<ListingPage>("GET", `/shops/${props.shopId}/listings`, {
					query: { state: "draft", limit },
				});
				const rows = (res.results ?? []).map(describeListing);
				return text(rows.length ? rows.join("\n") : "No draft listings.");
			}),
	);

	server.registerTool(
		"delete_draft_listing",
		{
			description:
				"Permanently delete a listing that is still a DRAFT (refuses anything else). Confirm with the user first.",
			inputSchema: { listing_id: z.number().int().positive() },
			annotations: { destructiveHint: true },
		},
		async ({ listing_id }) =>
			guard(async () => reply(await deleteDraft(etsy(), props.shopId, listing_id))),
	);
}
