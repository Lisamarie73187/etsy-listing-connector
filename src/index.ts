import { env } from "cloudflare:workers";
import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { app } from "./app";
import { EtsyMCP } from "./mcp";

export { EtsyMCP };

const publicUrl = (env.PUBLIC_URL || "http://localhost:8788").replace(/\/+$/, "");

export default new OAuthProvider({
	apiHandlers: { "/mcp": EtsyMCP.serve("/mcp") },
	authorizeEndpoint: "/authorize",
	tokenEndpoint: "/token",
	clientRegistrationEndpoint: "/register",
	defaultHandler: app as any,
	resourceMetadata: { resource: `${publicUrl}/mcp`, resource_name: "Etsy Listings" },
});
