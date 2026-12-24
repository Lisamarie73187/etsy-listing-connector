import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { createDraft, deleteDraft, type NewListing, updateDraft } from "../src/drafts";
import type { EtsyClient } from "../src/etsy";
import type { UploadRecord } from "../src/upload-store";

const SHOP = 10;

/** A stand-in Etsy client that records each call as "METHOD /path". */
function fakeEtsy(answer: (call: string) => unknown = () => ({})) {
	const calls: string[] = [];
	const request = vi.fn(async (method: string, path: string) => {
		const call = `${method} ${path}`;
		calls.push(call);
		return answer(call);
	});
	return { calls, etsy: { request } as unknown as Pick<EtsyClient, "request"> };
}

const listing = (state: string, shop_id = SHOP) => () => ({ listing_id: 1, shop_id, state, title: "Print" });

describe("updateDraft and deleteDraft", () => {
	it.each([
		["a live listing", listing("active"), "not a draft"],
		["another shop's listing", listing("draft", 99), "isn't in your shop"],
	])("leave %s alone", async (_name, answer, message) => {
		const { calls, etsy } = fakeEtsy(answer);
		for (const outcome of [await updateDraft(etsy, SHOP, 1, { title: "New" }), await deleteDraft(etsy, SHOP, 1)]) {
			expect(outcome.ok).toBe(false);
			expect(outcome.message).toContain(message);
		}
		expect(calls).toEqual(["GET /listings/1", "GET /listings/1"]);
	});

	it("change a draft", async () => {
		const { calls, etsy } = fakeEtsy(listing("draft"));
		expect((await updateDraft(etsy, SHOP, 1, { title: "New" })).ok).toBe(true);
		expect((await deleteDraft(etsy, SHOP, 1)).ok).toBe(true);
		expect(calls).toContain("PATCH /shops/10/listings/1");
		expect(calls).toContain("DELETE /listings/1");
	});
});

describe("createDraft", () => {
	const input: NewListing = {
		title: "Print",
		description: "A print",
		tags: ["art"],
		price: 5,
		taxonomy_id: 3,
		quantity: 999,
		who_made: "i_did",
		when_made: "made_to_order",
	};
	const upload: UploadRecord = {
		id: "u1",
		userId: "1",
		createdAt: 0,
		status: "ready",
		files: [{ key: "drafts-test/file.pdf", name: "file.pdf", size: 3, type: "application/pdf" }],
		mockups: [{ key: "drafts-test/0.jpg", name: "wall.jpg", size: 3, type: "image/jpeg", label: "Wall" }],
	};
	const store = async () => {
		await env.FILES.put("drafts-test/file.pdf", "pdf");
		await env.FILES.put("drafts-test/0.jpg", "jpg");
	};

	it("adds the photos, then the files", async () => {
		await store();
		const { calls, etsy } = fakeEtsy(() => ({ listing_id: 42 }));
		const outcome = await createDraft(etsy, env.FILES, SHOP, upload, input);
		expect(outcome).toMatchObject({ ok: true, listingId: 42 });
		expect(calls).toEqual([
			"POST /shops/10/listings",
			"POST /shops/10/listings/42/images",
			"POST /shops/10/listings/42/files",
		]);
	});

	it("removes the half-made draft when a later step fails", async () => {
		await store();
		const { calls, etsy } = fakeEtsy((call) => {
			if (call.endsWith("/files")) throw new Error("boom");
			return { listing_id: 42 };
		});
		const outcome = await createDraft(etsy, env.FILES, SHOP, upload, input);
		expect(outcome.ok).toBe(false);
		expect(outcome.listingId).toBeUndefined();
		expect(calls.at(-1)).toBe("DELETE /listings/42");
	});

	it("says which draft is left over if it can't be removed", async () => {
		await store();
		const { etsy } = fakeEtsy((call) => {
			if (call.endsWith("/files") || call.startsWith("DELETE")) throw new Error("boom");
			return { listing_id: 42 };
		});
		const outcome = await createDraft(etsy, env.FILES, SHOP, upload, input);
		expect(outcome.message).toContain("Draft 42 is incomplete");
	});
});
