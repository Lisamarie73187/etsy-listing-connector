/**
 * Etsy Open API v3 client: OAuth token exchange/refresh and authenticated requests.
 *
 * Etsy tokens are stored in KV (key `etsy:tokens:<user_id>`) instead of in the MCP grant,
 * because Etsy access tokens last only an hour and rotate their refresh token on each use.
 * Keeping them in one place means every tool call sees the newest pair.
 */

const API_BASE = "https://api.etsy.com/v3/application";
const TOKEN_URL = "https://api.etsy.com/v3/public/oauth/token";
export const ETSY_CONNECT_URL = "https://www.etsy.com/oauth/connect";
export const ETSY_SCOPES = ["listings_r", "listings_w", "listings_d", "shops_r", "profile_r"];

type TokenResponse = {
	access_token: string;
	refresh_token: string;
	expires_in: number;
	token_type: string;
};

export type StoredTokens = {
	access_token: string;
	refresh_token: string;
	/** epoch ms */
	expires_at: number;
};

export class EtsyError extends Error {
	constructor(
		public status: number,
		message: string,
	) {
		super(message);
	}
}

/** Header Etsy requires on every request: keystring and shared secret joined by a colon. */
export function apiKey(env: Env): string {
	return `${env.ETSY_KEYSTRING}:${env.ETSY_SHARED_SECRET}`;
}

function toStored(t: TokenResponse): StoredTokens {
	return {
		access_token: t.access_token,
		refresh_token: t.refresh_token,
		expires_at: Date.now() + t.expires_in * 1000,
	};
}

async function tokenRequest(body: Record<string, string>): Promise<StoredTokens> {
	const res = await fetch(TOKEN_URL, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams(body),
	});
	const text = await res.text();
	if (!res.ok) {
		throw new EtsyError(res.status, `Etsy token request failed (${res.status}): ${text}`);
	}
	return toStored(JSON.parse(text) as TokenResponse);
}

export function exchangeCode(env: Env, code: string, verifier: string, redirectUri: string) {
	return tokenRequest({
		grant_type: "authorization_code",
		client_id: env.ETSY_KEYSTRING,
		redirect_uri: redirectUri,
		code,
		code_verifier: verifier,
	});
}

function refreshTokens(env: Env, refreshToken: string) {
	return tokenRequest({
		grant_type: "refresh_token",
		client_id: env.ETSY_KEYSTRING,
		refresh_token: refreshToken,
	});
}

/** Etsy access tokens are prefixed with the numeric user id: "12345678.abcdef…" */
export function userIdFromToken(accessToken: string): string {
	return accessToken.split(".")[0];
}

export const tokenKey = (userId: string) => `etsy:tokens:${userId}`;

export async function saveTokens(env: Env, userId: string, tokens: StoredTokens) {
	await env.OAUTH_KV.put(tokenKey(userId), JSON.stringify(tokens));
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

	private async loadTokens(): Promise<StoredTokens> {
		const raw = await this.env.OAUTH_KV.get(tokenKey(this.userId));
		if (!raw) {
			throw new EtsyError(
				401,
				"No Etsy sign-in is stored. Disconnect and reconnect the Etsy connector in Claude's settings.",
			);
		}
		return JSON.parse(raw) as StoredTokens;
	}

	private async accessToken(forceRefresh = false): Promise<string> {
		const tokens = await this.loadTokens();
		if (!forceRefresh && tokens.expires_at - 60_000 > Date.now()) return tokens.access_token;
		let fresh: StoredTokens;
		try {
			fresh = await refreshTokens(this.env, tokens.refresh_token);
		} catch (e) {
			// Another request may have rotated the refresh token a moment ago; use theirs.
			const latest = await this.loadTokens();
			if (latest.refresh_token !== tokens.refresh_token && latest.expires_at > Date.now()) {
				return latest.access_token;
			}
			throw new EtsyError(
				401,
				"Etsy sign-in expired (refresh tokens last 90 days). Reconnect the Etsy connector in Claude's settings.",
			);
		}
		await saveTokens(this.env, this.userId, fresh);
		return fresh.access_token;
	}

	async request<T = any>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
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

		for (let attempt = 0; attempt < 2; attempt++) {
			const token = await this.accessToken(attempt > 0);
			const res = await fetch(url, {
				method,
				headers: { ...headers, Authorization: `Bearer ${token}` },
				body,
			});
			if (res.status === 401 && attempt === 0) continue;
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
export async function publicRequest<T = any>(env: Env, path: string): Promise<T> {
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
