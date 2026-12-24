/** Operations that change listings in Etsy. All of them only ever touch drafts. */
import type { EtsyClient } from "./etsy";
import { editorUrl } from "./listing";
import type { Listing } from "./types";
import type { UploadRecord } from "./upload-store";

type Etsy = Pick<EtsyClient, "request">;
export type Outcome = { ok: boolean; message: string };

export type NewListing = {
	title: string;
	description: string;
	tags: string[];
	price: number;
	taxonomy_id: number;
	quantity: number;
	who_made: string;
	when_made: string;
	shop_section_id?: number;
	materials?: string[];
	styles?: string[];
	image_alt_texts?: string[];
};

export type ListingChanges = {
	title?: string;
	description?: string;
	tags?: string[];
	taxonomy_id?: number;
	shop_section_id?: number;
};

/**
 * Creates the draft, then adds its photos and files. If any step after creation fails the
 * half-made draft is deleted, so trying again doesn't leave duplicates.
 */
export async function createDraft(
	etsy: Etsy,
	bucket: R2Bucket,
	shopId: number,
	upload: UploadRecord,
	input: NewListing,
): Promise<Outcome & { listingId?: number }> {
	const { listing_id: listingId } = await etsy.request<{ listing_id: number }>("POST", `/shops/${shopId}/listings`, {
		form: {
			type: "download",
			quantity: input.quantity,
			title: input.title,
			description: input.description,
			price: input.price,
			who_made: input.who_made,
			when_made: input.when_made,
			is_supply: false,
			taxonomy_id: input.taxonomy_id,
			tags: input.tags.length ? input.tags.join(",") : undefined,
			shop_section_id: input.shop_section_id,
			materials: input.materials?.length ? input.materials.join(",") : undefined,
			styles: input.styles?.length ? input.styles.join(",") : undefined,
		},
	});

	const load = async (key: string, label: string) => {
		const obj = await bucket.get(key);
		if (!obj) throw new Error(`${label} is missing from storage`);
		return obj.arrayBuffer();
	};

	try {
		for (const [i, m] of upload.mockups.entries()) {
			const form = new FormData();
			form.append("image", new File([await load(m.key, `Mockup ${m.label}`)], m.name, { type: "image/jpeg" }));
			form.append("rank", String(i + 1));
			const alt = input.image_alt_texts?.[i];
			if (alt) form.append("alt_text", alt);
			await etsy.request("POST", `/shops/${shopId}/listings/${listingId}/images`, { multipart: form });
		}
		for (const [i, f] of upload.files.entries()) {
			const form = new FormData();
			form.append("file", new File([await load(f.key, `File ${f.name}`)], f.name, { type: f.type }));
			form.append("name", f.name);
			form.append("rank", String(i + 1));
			await etsy.request("POST", `/shops/${shopId}/listings/${listingId}/files`, { multipart: form });
		}
	} catch (e) {
		const why = e instanceof Error ? e.message : String(e);
		try {
			await etsy.request("DELETE", `/listings/${listingId}`);
		} catch {
			return {
				ok: false,
				message: `Adding photos or files failed: ${why}\nDraft ${listingId} is incomplete and couldn't be removed automatically: ${editorUrl(listingId)}\nDelete it with delete_draft_listing before trying again.`,
			};
		}
		return {
			ok: false,
			message: `Adding photos or files failed: ${why}\nThe incomplete draft was removed, so it's safe to try again.`,
		};
	}

	return {
		ok: true,
		listingId,
		message: `Draft listing ${listingId} created with ${upload.mockups.length} photo(s) and ${upload.files.length} download file(s).\nReview and publish it here: ${editorUrl(listingId)}\nlisting_id: ${listingId}`,
	};
}

/** Looks up a listing and refuses anything that isn't a draft in this shop. */
async function findDraft(etsy: Etsy, shopId: number, listingId: number): Promise<Listing | string> {
	const listing = await etsy.request<Listing>("GET", `/listings/${listingId}`);
	if (listing.shop_id !== shopId) return "That listing isn't in your shop.";
	if (listing.state !== "draft") return `Listing ${listingId} is ${listing.state}, not a draft. Nothing was changed.`;
	return listing;
}

export async function updateDraft(etsy: Etsy, shopId: number, listingId: number, changes: ListingChanges): Promise<Outcome> {
	const draft = await findDraft(etsy, shopId, listingId);
	if (typeof draft === "string") return { ok: false, message: draft };
	await etsy.request("PATCH", `/shops/${shopId}/listings/${listingId}`, {
		form: {
			title: changes.title,
			description: changes.description,
			tags: changes.tags?.join(","),
			taxonomy_id: changes.taxonomy_id,
			shop_section_id: changes.shop_section_id,
		},
	});
	return { ok: true, message: `Updated listing ${listingId}: ${editorUrl(listingId)}` };
}

export async function deleteDraft(etsy: Etsy, shopId: number, listingId: number): Promise<Outcome> {
	const draft = await findDraft(etsy, shopId, listingId);
	if (typeof draft === "string") return { ok: false, message: draft };
	await etsy.request("DELETE", `/listings/${listingId}`);
	return { ok: true, message: `Deleted draft ${listingId} ("${draft.title}").` };
}
