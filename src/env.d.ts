// Secrets and vars that `wrangler types` can't see (set with `wrangler secret put` / .dev.vars).
interface ConnectorSecrets {
	ETSY_KEYSTRING: string;
	ETSY_SHARED_SECRET: string;
	APP_SECRET: string;
}
interface Env extends ConnectorSecrets {}
declare namespace Cloudflare {
	interface Env extends ConnectorSecrets {}
}
