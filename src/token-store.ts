import { DurableObject } from "cloudflare:workers";
import { EtsyError, refreshTokens, type StoredTokens } from "./etsy-oauth";

export type TokenResult = { ok: true; token: string } | { ok: false; status: number; message: string };

const RECONNECT = "Disconnect and reconnect the Etsy connector in Claude's settings.";

/**
 * One instance per Etsy user. Etsy rotates the refresh token on every use, so reads and
 * refreshes must be strongly consistent and happen one at a time.
 */
export class TokenStore extends DurableObject<Env> {
	private refreshing?: Promise<TokenResult>;

	async save(tokens: StoredTokens): Promise<void> {
		await this.ctx.storage.put("tokens", tokens);
	}

	/**
	 * @param userId used to pick up tokens saved in KV by earlier versions
	 * @param rejected an access token Etsy just refused, which forces a refresh
	 */
	async accessToken(userId: string, rejected?: string): Promise<TokenResult> {
		const tokens =
			(await this.ctx.storage.get<StoredTokens>("tokens")) ??
			(await this.env.OAUTH_KV.get<StoredTokens>(`etsy:tokens:${userId}`, "json"));
		if (!tokens) return { ok: false, status: 401, message: `No Etsy sign-in is stored. ${RECONNECT}` };

		const usable = tokens.expires_at - 60_000 > Date.now() && tokens.access_token !== rejected;
		if (usable) return { ok: true, token: tokens.access_token };

		this.refreshing ??= this.refresh(tokens.refresh_token).finally(() => {
			this.refreshing = undefined;
		});
		return this.refreshing;
	}

	private async refresh(refreshToken: string): Promise<TokenResult> {
		try {
			const fresh = await refreshTokens(this.env, refreshToken);
			await this.save(fresh);
			return { ok: true, token: fresh.access_token };
		} catch (e) {
			const status = e instanceof EtsyError ? e.status : 0;
			if (status === 400 || status === 401) {
				return { ok: false, status: 401, message: `Etsy sign-in expired (it lasts 90 days without use). ${RECONNECT}` };
			}
			console.error("Etsy token refresh failed", e);
			return { ok: false, status: 503, message: "Etsy couldn't be reached to renew the sign-in. Try again in a minute." };
		}
	}
}
