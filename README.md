# Etsy Listing Connector

A connector for Claude that turns your digital download files into **draft** Etsy listings. You chat with Claude as usual; Claude uses this connector to create the drafts in your shop.

**How using it works**

1. In Claude, say something like *"Let's make a new Etsy listing."*
2. Claude gives you an upload link. On that page you add your download files (up to 5, 20MB each), pick which listing photos to include, and click **Upload**. The mockup photos (framed on a wall, on a desk, on a tablet, a "what's included" card, and the plain design) are made from your design in your browser.
3. Tell Claude you're done. Claude looks at the design and writes the title, description and tags, picks a category, and shows you everything to approve.
4. Once you approve, Claude creates the draft with the photos and files attached and gives you the Etsy editor link. You review it and click Publish on Etsy.

It only creates **drafts**, so nothing goes live and nothing is charged until you publish on Etsy (Etsy's normal $0.20 listing fee applies then).

## What it costs to run

Nothing beyond Etsy's normal fees, as long as you stay within Cloudflare's free tier (Workers, KV, Durable Objects and R2 all have one, and a personal tool uses a tiny fraction). There is no Anthropic API cost: Claude writes the listings in your normal chat.

Note: Cloudflare asks for a payment method before it turns on R2 storage, even on the free tier.

## One-time setup (about 15 minutes)

You need Node.js 20+ and a free Cloudflare account.

```bash
npm install
npx wrangler login
```

**1. Create storage**

```bash
npx wrangler kv namespace create OAUTH_KV
npx wrangler r2 bucket create etsy-listing-uploads
```

Paste the KV `id` it prints into `wrangler.jsonc`, replacing `REPLACE_WITH_KV_ID`.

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

Click Connect. You'll see a confirmation page, then Etsy's sign-in. Approve access, and you're set.

The first Etsy account that signs in becomes the only account allowed to use this connector.

## Tools Claude gets

| Tool | What it does |
| --- | --- |
| `get_upload_link` | Makes a 24-hour upload link for your files |
| `get_upload` | Shows Claude the uploaded files, chosen photos, your notes and a preview of the design |
| `search_categories` | Finds the Etsy category (taxonomy id) for the listing |
| `get_shop` | Shop name, currency and sections |
| `create_draft_listing` | Creates the draft, uploads the photos in order, attaches the download files |
| `update_draft_listing` | Changes title, description, tags, category or section |
| `list_draft_listings` | Lists your drafts |
| `delete_draft_listing` | Deletes a listing, but only if it's still a draft |

Price changes after creation are easiest in Etsy's editor.

## Good to know

- **Re-signing in:** Etsy's sign-in lasts 90 days without use. If Claude says it expired, disconnect and reconnect the connector in Claude's settings.
- **Old uploads:** files stay in R2 after the listing is made. To delete them automatically after 30 days, add a lifecycle rule to the `etsy-listing-uploads` bucket in the Cloudflare dashboard (R2 → bucket → Settings → Object lifecycle rules).
- **Local testing:** copy `.dev.vars.example` to `.dev.vars`, fill it in, and run `npm run dev`. Etsy needs an https callback, so real Etsy sign-in only works on the deployed worker.
- **Logs:** `npx wrangler tail` shows live logs if something fails.

## Files

- `src/index.ts`: entry point, OAuth setup for Claude
- `src/app.ts`: consent page, Etsy sign-in (OAuth 2.0 + PKCE) and the upload API
- `src/mcp.ts`: the tools Claude uses
- `src/etsy.ts`: Etsy API client with automatic token refresh
- `src/uploads.ts`: signed upload links and upload records
- `public/`: the upload page and mockup renderer
