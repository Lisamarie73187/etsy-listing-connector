import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

const HOUR = 60 * 60 * 1000;
const tokens = (name: string, expiresAt: number) => ({
	access_token: `${name}-access`,
	refresh_token: `${name}-refresh`,
	expires_at: expiresAt,
});
const etsyReturns = (status: number) =>
	vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
		Response.json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 }, { status }),
	);

// Each test uses its own user id, so it gets its own Durable Object.
const store = (userId: string) => env.TOKENS.getByName(userId);

afterEach(() => vi.restoreAllMocks());

describe("TokenStore", () => {
	it("reuses a token that hasn't expired", async () => {
		const fetch = etsyReturns(200);
		await store("fresh").save(tokens("old", Date.now() + HOUR));
		expect(await store("fresh").accessToken("fresh")).toEqual({ ok: true, token: "old-access" });
		expect(fetch).not.toHaveBeenCalled();
	});

	it("refreshes only once when several requests arrive together", async () => {
		const fetch = etsyReturns(200);
		await store("race").save(tokens("old", 0));
		const results = await Promise.all([1, 2, 3].map(() => store("race").accessToken("race")));
		expect(results).toEqual(Array(3).fill({ ok: true, token: "new-access" }));
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("refreshes a token Etsy rejected, even if it looks current", async () => {
		etsyReturns(200);
		await store("rejected").save(tokens("old", Date.now() + HOUR));
		expect(await store("rejected").accessToken("rejected", "old-access")).toEqual({ ok: true, token: "new-access" });
	});

	it("asks the user to reconnect when the refresh token is refused", async () => {
		etsyReturns(400);
		await store("expired").save(tokens("old", 0));
		expect(await store("expired").accessToken("expired")).toMatchObject({ ok: false, status: 401 });
	});

	it("doesn't blame the sign-in when Etsy is down", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		etsyReturns(500);
		await store("outage").save(tokens("old", 0));
		expect(await store("outage").accessToken("outage")).toMatchObject({ ok: false, status: 503 });
	});

	it("picks up tokens an earlier version saved in KV", async () => {
		await env.OAUTH_KV.put("etsy:tokens:legacy", JSON.stringify(tokens("kv", Date.now() + HOUR)));
		expect(await store("legacy").accessToken("legacy")).toEqual({ ok: true, token: "kv-access" });
	});
});
