# Etsy Listing Connector

A connector for Claude that turns your digital download files into **draft** Etsy listings. You chat with Claude as usual; Claude uses this connector to create the drafts in your shop.

**How using it works**

1. In Claude, say something like *"Let's make a new Etsy listing."*
2. Claude gives you an upload link. On that page you add your download files (up to 5, 20MB each), pick which listing photos to include, and click **Upload**. The mockup photos (framed on a wall, on a desk, on a tablet, a "what's included" card, and the plain design) are made from your design in your browser.
3. Tell Claude you're done. Claude looks at the design and writes the title, description and tags, picks a category, and shows you everything to approve.
4. Once you approve, Claude creates the draft with the photos and files attached and gives you the Etsy editor link. You review it and click Publish on Etsy.

![The upload page: choosing the download files and the design used for the photos](docs/upload-files.png)

![Listing photos rendered in the browser from the design](docs/listing-photos.png)

It only creates **drafts**, so nothing goes live and nothing is charged until you publish on Etsy (Etsy's normal $0.20 listing fee applies then).

## What it costs to run

Nothing beyond Etsy's normal fees, as long as you stay within Cloudflare's free tier (Workers, KV, Durable Objects and R2 all have one, and a personal tool uses a tiny fraction). There is no Anthropic API cost: Claude writes the listings in your normal chat.

Note: Cloudflare asks for a payment method before it turns on R2 storage, even on the free tier.

## One-time setup (about 15 minutes)

You need Node.js 22.19+ and a free Cloudflare account.

```bash
npm install
npx wrangler login
```

**1. Create storage**

```bash
npx wrangler kv namespace create OAUTH_KV
npx wrangler r2 bucket create etsy-listing-uploads
```

Paste the KV `id` it prints into `wrangler.jsonc`, in place of the one under `kv_namespaces`.

**2. Add your secrets**

Your keystring and shared secret are on your app's page at https://www.etsy.com/developers/your-apps.

```bash
npx wrangler secret put ETSY_KEYSTRING
npx wrangler secret put ETSY_SHARED_SECRET
npx wrangler secret put APP_SECRET        # any random string, 32+ characters
```

To make a random `APP_SECRET`: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

**3. Deploy, then set your address**

```bash
npm run deploy
```

It prints your worker's address, like `https://etsy-listing-connector.yourname.workers.dev`. Put that in `wrangler.jsonc` as `PUBLIC_URL` (no trailing slash), then deploy again:

```bash
npm run deploy
```

**4. Tell Etsy about the callback**

On your app's page in Etsy's developer settings, add this callback URL:

```
https://etsy-listing-connector.yourname.workers.dev/callback
```

**5. Add it to Claude**

In Claude, open Settings → Connectors, add a custom connector, and enter:

```
https://etsy-listing-connector.yourname.workers.dev/mcp
```

**Do this right after deploying** (see the note below). Click Connect. You'll see a confirmation page, then Etsy's sign-in. Approve access, and you're set.

The first Etsy account that signs in becomes the only account allowed to use this connector. Until you sign in, anyone who has your worker's address could claim it.

## Tools Claude gets

| Tool | What it does |
| --- | --- |
| `get_upload_link` | Makes a 24-hour upload link for your files |
| `get_upload` | Shows Claude the uploaded files, chosen photos, your notes and a preview of the design |
| `search_categories` | Finds the Etsy category (taxonomy id) for the listing |
| `get_shop` | Shop name, currency and sections |
| `create_draft_listing` | Creates the draft, uploads the photos in order, attaches the download files |
| `update_draft_listing` | Changes title, description, tags, category or section of a draft |
| `list_draft_listings` | Lists your drafts |
| `delete_draft_listing` | Deletes a listing, but only if it's still a draft |

Price changes after creation are easiest in Etsy's editor.

## Good to know

- **Re-signing in:** Etsy's sign-in lasts 90 days without use. If Claude says it expired, disconnect and reconnect the connector in Claude's settings.
- **Old uploads:** files stay in R2 after the listing is made. To delete them automatically after 30 days, add a lifecycle rule to the `etsy-listing-uploads` bucket in the Cloudflare dashboard (R2 → bucket → Settings → Object lifecycle rules).
- **Local testing:** copy `.dev.vars.example` to `.dev.vars`, fill it in, and run `npm run dev`. Etsy needs an https callback, so real Etsy sign-in only works on the deployed worker.
- **Logs:** `npx wrangler tail` shows live logs if something fails.

## How it works

```
Claude ──MCP + OAuth──▶ Worker ──OAuth 2.0 + PKCE──▶ Etsy API
                          │
Browser (upload page) ────┤
                          ├── R2: download files and photos
                          ├── Durable Objects: Etsy tokens, upload records, MCP sessions
                          └── KV: OAuth grants, category cache
```

## Design decisions

- **Drafts only.** A model writes the listing, so a person reviews it before it goes live or costs anything. Updates and deletes check that the listing is a draft in your shop.
- **Rules are enforced in code.** Claude is told Etsy's text rules, and `validateListingText` checks them again before anything is sent.
- **Mockups render in the browser.** Canvas does the drawing, so the Worker needs no image library and stays small.
- **Durable Objects for changing state.** Etsy replaces the refresh token every time it's used, and KV can serve a stale copy for a minute. One object per user refreshes tokens one request at a time. One object per upload stops two requests from creating two listings.
- **No half-made listings.** If adding a photo or file fails, the new draft is deleted so a retry starts clean.
- **Signed upload links.** The upload page accepts writes only with an HMAC-signed link that expires after 24 hours.

## Development

```bash
npm run type-check
npm test
```

Tests run inside the Workers runtime with local Durable Objects, KV and R2. Etsy is faked, so no account or keys are needed. CI runs both on every push to `main` and on pull requests.

## Files

- `src/index.ts`: entry point, OAuth setup for Claude
- `src/app.ts`: consent page and Etsy sign-in
- `src/upload-api.ts`: HTTP API for the upload page
- `src/mcp.ts`: the MCP server
- `src/tools.ts`: the tools Claude uses
- `src/drafts.ts`: creating, updating and deleting draft listings
- `src/listing.ts`: Etsy text rules and category search
- `src/etsy.ts`, `src/etsy-oauth.ts`: Etsy API client and token requests
- `src/token-store.ts`, `src/upload-store.ts`: Durable Objects
- `src/uploads.ts`: signed upload links and limits
- `public/upload.js`: upload page
- `public/mockups.js`: listing photo renderers
- `test/`: tests
