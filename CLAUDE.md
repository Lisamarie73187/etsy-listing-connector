# Etsy Listing Connector

A Cloudflare Worker that is an MCP server: it lets Claude create draft Etsy listings for digital downloads. See README.md for setup and the file map.

## Commands

- `npm run type-check` and `npm test`: run both before calling a change done
- `npm run dev`: local worker on port 8788 (real Etsy sign-in needs the deployed https callback)
- `npm run cf-typegen`: after changing bindings in `wrangler.jsonc`
- `npm run deploy`: only when asked

## Rules

- Drafts only. Any tool that changes a listing must first check it is a draft in the owner's shop (`findDraft` in `src/drafts.ts`). Never publish a listing.
- State that changes and is read back right away belongs in a Durable Object, not KV.
- Durable Object migrations in `wrangler.jsonc` are append-only.
- Tests never call the real Etsy API.
- Keep logic out of `src/tools.ts`: put it in `drafts.ts` or `listing.ts` with a test.
- `public/vendor/` and `worker-configuration.d.ts` are generated. Don't edit them by hand.
- `@modelcontextprotocol/sdk` is pinned to the exact version `agents` requires; upgrade them together.
