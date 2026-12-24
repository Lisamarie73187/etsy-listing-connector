/** Etsy OAuth 2.0: authorization code exchange and token refresh. */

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
	const t = JSON.parse(text) as TokenResponse;
	return { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Date.now() + t.expires_in * 1000 };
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

export function refreshTokens(env: Env, refreshToken: string) {
	return tokenRequest({
		grant_type: "refresh_token",
		client_id: env.ETSY_KEYSTRING,
		refresh_token: refreshToken,
	});
}
