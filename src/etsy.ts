/**
 * Etsy Open API v3 client. Tokens live in the TokenStore Durable Object rather than in the
 * MCP grant, because Etsy access tokens last an hour and rotate their refresh token.
 */
import { EtsyError, type StoredTokens } from "./etsy-oauth";

export { EtsyError };

const API_BASE = "https://api.etsy.com/v3/application";

/** Header Etsy requires on every request: keystring and shared secret joined by a colon. */
export function apiKey(env: Env): string {
	return `${env.ETSY_KEYSTRING}:${env.ETSY_SHARED_SECRET}`;
}

/** Etsy access tokens are prefixed with the numeric user id: "12345678.abcdef…" */
export function userIdFromToken(accessToken: string): string {
	return accessToken.split(".")[0];
}

export async function saveTokens(env: Env, userId: string, tokens: StoredTokens) {
	await env.TOKENS.getByName(userId).save(tokens);
}

type RequestOptions = {
	query?: Record<string, string | number | undefined>;
	/** application/x-www-form-urlencoded body */
	form?: Record<string, string | number | boolean | undefined>;
	/** multipart/form-data body */
	multipart?: FormData;
};

export class EtsyClient {
	constructor(
		private env: Env,
		readonly userId: string,
	) {}

	private async accessToken(rejected?: string): Promise<string> {
		const result = await this.env.TOKENS.getByName(this.userId).accessToken(this.userId, rejected);
		if (!result.ok) throw new EtsyError(result.status, result.message);
		return result.token;
	}

	async request<T = unknown>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
		const url = new URL(API_BASE + path);
		for (const [k, v] of Object.entries(opts.query ?? {})) {
			if (v !== undefined) url.searchParams.set(k, String(v));
		}

		let body: BodyInit | undefined;
		const headers: Record<string, string> = { "x-api-key": apiKey(this.env) };
		if (opts.form) {
			const params = new URLSearchParams();
			for (const [k, v] of Object.entries(opts.form)) {
				if (v !== undefined) params.set(k, String(v));
			}
			body = params;
			headers["Content-Type"] = "application/x-www-form-urlencoded";
		} else if (opts.multipart) {
			body = opts.multipart;
		}

		let rejected: string | undefined;
		for (let attempt = 0; attempt < 2; attempt++) {
			const token = await this.accessToken(rejected);
			const res = await fetch(url, {
				method,
				headers: { ...headers, Authorization: `Bearer ${token}` },
				body,
			});
			if (res.status === 401 && attempt === 0) {
				rejected = token;
				continue;
			}
			if (res.status === 204) return undefined as T;
			const text = await res.text();
			if (!res.ok) {
				let message = text;
				try {
					const j = JSON.parse(text);
					message = j.error_description || j.error || text;
				} catch {}
				throw new EtsyError(res.status, `Etsy ${method} ${path} failed (${res.status}): ${message}`);
			}
			return (text ? JSON.parse(text) : undefined) as T;
		}
		throw new EtsyError(401, "Etsy rejected the sign-in. Reconnect the Etsy connector in Claude's settings.");
	}
}

/** Public, key-only request (no user token), e.g. the seller taxonomy. */
export async function publicRequest<T = unknown>(env: Env, path: string): Promise<T> {
	const res = await fetch(API_BASE + path, { headers: { "x-api-key": apiKey(env) } });
	const text = await res.text();
	if (!res.ok) throw new EtsyError(res.status, `Etsy GET ${path} failed (${res.status}): ${text}`);
	return JSON.parse(text) as T;
}

/** Numeric user id + shop for a freshly issued token. */
export async function whoAmI(env: Env, accessToken: string) {
	const headers = { "x-api-key": apiKey(env), Authorization: `Bearer ${accessToken}` };
	let userId = userIdFromToken(accessToken);
	let shopId: number | undefined;
	const me = await fetch(`${API_BASE}/users/me`, { headers });
	if (me.ok) {
		const j = (await me.json()) as { user_id: number; shop_id?: number };
		userId = String(j.user_id);
		shopId = j.shop_id;
	}
	const shopRes = await fetch(`${API_BASE}/users/${userId}/shops`, { headers });
	if (!shopRes.ok) {
		throw new EtsyError(shopRes.status, `Could not find an Etsy shop for this account: ${await shopRes.text()}`);
	}
	const shop = (await shopRes.json()) as { shop_id: number; shop_name: string };
	return { userId, shopId: shopId ?? shop.shop_id, shopName: shop.shop_name };
}
