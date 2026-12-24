import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpAgent } from "agents/mcp";
import { registerTools } from "./tools";
import type { Props } from "./types";

const INSTRUCTIONS = `Creates Etsy DRAFT listings for digital downloads in the user's shop.

Workflow:
1. Call get_upload_link and give the user the link. On that page they add their download file(s) and the app renders listing mockup photos from them.
2. When the user says they're done, call get_upload to see the design and file details.
3. Write the listing: title, description, up to 13 tags. Call search_categories to pick a taxonomy_id (e.g. "digital prints", "planners"). Ask the user for the price if they haven't given one.
4. Show the user the title, description, tags, category and price, and get a clear OK, then call create_draft_listing.
Listings are only ever created as drafts; the user reviews and publishes them on Etsy (publishing costs a $0.20 listing fee).

Etsy rules: title max 140 characters, letters/numbers/punctuation only, and the characters % : & + at most once each. Tags: max 13, each max 20 characters, only letters, numbers, spaces, - and '. Don't claim the item is physical or ships; buyers download it after purchase.`;

export class EtsyMCP extends McpAgent<Env, Record<string, never>, Props> {
	server = new McpServer({ name: "Etsy Listings", version: "1.0.0" }, { instructions: INSTRUCTIONS });

	async init() {
		registerTools(this.server, this.env, this.props!);
	}
}
