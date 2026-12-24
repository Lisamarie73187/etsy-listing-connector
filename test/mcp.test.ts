import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerTools } from "../src/tools";
import { uploadStore } from "../src/uploads";

afterEach(() => vi.restoreAllMocks());

/** Connects a real MCP client to the tools. */
async function connect() {
	const server = new McpServer({ name: "test", version: "1.0.0" });
	registerTools(server, env, { userId: "1", shopId: 10, shopName: "Shop" });
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: "test", version: "1.0.0" });
	await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
	return client;
}

const textOf = (result: unknown) => (result as { content: { text: string }[] }).content[0].text;

describe("MCP tools", () => {
	it("registers every tool", async () => {
		const client = await connect();
		const names = (await client.listTools()).tools.map((t) => t.name);
		expect(names.sort()).toEqual([
			"create_draft_listing",
			"delete_draft_listing",
			"get_shop",
			"get_upload",
			"get_upload_link",
			"list_draft_listings",
			"search_categories",
			"update_draft_listing",
		]);
	});

	it("makes one listing per upload", async () => {
		await env.TOKENS.getByName("1").save({ access_token: "1.a", refresh_token: "r", expires_at: Date.now() + 3_600_000 });
		const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ listing_id: 42 }));
		const store = uploadStore(env, "once");
		await store.create({ id: "once", userId: "1", createdAt: Date.now(), status: "ready", files: [], mockups: [] });

		const args = { upload_id: "once", title: "Print", description: "A print", tags: [], price: 5, taxonomy_id: 3 };
		const client = await connect();
		const first = await client.callTool({ name: "create_draft_listing", arguments: args });
		const second = await client.callTool({ name: "create_draft_listing", arguments: args });

		expect(textOf(first)).toContain("Draft listing 42 created");
		expect(textOf(second)).toContain("already used for listing 42");
		expect(fetch).toHaveBeenCalledTimes(1);
	});
});
