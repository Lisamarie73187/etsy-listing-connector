import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	// Some dependencies ship source maps without sources; hide that noise.
	server: { sourcemapIgnoreList: () => true },
	logLevel: "error",
	plugins: [
		cloudflareTest({
			wrangler: { configPath: "./wrangler.jsonc" },
			// Fake values: tests never talk to Etsy.
			miniflare: {
				bindings: {
					ETSY_KEYSTRING: "test-keystring",
					ETSY_SHARED_SECRET: "test-secret",
					APP_SECRET: "test-app-secret-that-is-32-characters",
				},
			},
		}),
	],
});
