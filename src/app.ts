import {
	AuthorizationError,
	authorizationErrorRedirect,
	CimdFetchError,
	type ConsentDescription,
	type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import {
	ETSY_CONNECT_URL,
	ETSY_SCOPES,
	EtsyError,
	exchangeCode,
	saveTokens,
	whoAmI,
} from "./etsy";
import {
	getUpload,
	MAX_FILE_BYTES,
	MAX_FILES,
	MAX_IMAGE_BYTES,
	MAX_MOCKUPS,
	putUpload,
	safeName,
	type StoredFile,
	verifyUploadToken,
} from "./uploads";

export type Props = { userId: string; shopId: number; shopName: string };

type Bindings = Env & { OAUTH_PROVIDER: OAuthHelpers };
export const app = new Hono<{ Bindings: Bindings }>();

const OWNER_KEY = "owner:etsy_user_id";

const escape = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(title: string, body: string, headers?: Headers, status = 200) {
	const h = headers ?? new Headers();
	h.set("Content-Type", "text/html; charset=utf-8");
	return new Response(
		`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title><link rel="stylesheet" href="/style.css"></head>
<body><main class="card narrow">${body}</main></body></html>`,
		{ status, headers: h },
	);
}

function errorPage(message: string, status = 400) {
	return page("Something went wrong", `<h1>Something went wrong</h1><p>${escape(message)}</p>`, undefined, status);
}

function consentPage(d: ConsentDescription, handle: string) {
	const origin = d.clientDomain
		? `Published by <strong>${escape(d.clientDomain)}</strong>.`
		: "This app registered itself, so its name isn't verified.";
	return `<h1>Connect ${escape(d.clientName)} to your Etsy shop?</h1>
<p>${origin} Access will be sent to <strong>${escape(d.redirectHost)}</strong>.</p>
${d.redirectIsLoopback ? "<p class=\"warn\"><strong>This sends access to an app on your computer.</strong> Continue only if you just started connecting from it.</p>" : ""}
<p>It will be able to read your shop, and create, edit and delete <em>draft</em> listings. Next you'll sign in on Etsy.</p>
<form method="post">
<input type="hidden" name="handle" value="${escape(handle)}">
<div class="row"><button name="decision" value="approve" class="primary">Continue to Etsy</button>
<button name="decision" value="deny">Cancel</button></div>
</form>`;
}

async function s256(verifier: string) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	let s = "";
	for (const b of new Uint8Array(digest)) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomVerifier() {
	const bytes = crypto.getRandomValues(new Uint8Array(48));
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function handleAuthError(error: unknown) {
	if (error instanceof AuthorizationError && error.redirectTo) {
		return Response.redirect(error.redirectTo, 302);
	}
	if (error instanceof AuthorizationError) {
		return errorPage(`${error.description ?? "This sign-in link expired or was already used."} Start connecting again from Claude.`);
	}
	if (error instanceof CimdFetchError) return errorPage("This app could not be verified.");
	throw error;
}

app.get("/", (c) =>
	page(
		"Etsy listing connector",
		`<h1>Etsy listing connector</h1><p>This server is running. Add <code>${escape(new URL("/mcp", c.req.url).href)}</code> as a custom connector in Claude.</p>`,
	),
);

// ---- MCP client authorization (Claude) → Etsy sign-in ---------------------------------

app.get("/authorize", async (c) => {
	try {
		const oauth = c.env.OAUTH_PROVIDER;
		const request = await oauth.parseAuthRequest(c.req.raw);
		const details = await oauth.describeConsent(request);
		const consent = await oauth.beginConsent(request);
		return page("Connect to Etsy", consentPage(details, consent.handle), consent.headers);
	} catch (e) {
		return handleAuthError(e);
	}
});

app.post("/authorize", async (c) => {
	try {
		const oauth = c.env.OAUTH_PROVIDER;
		const form = await c.req.raw.formData();
		const handle = String(form.get("handle") ?? "");
		if (form.get("decision") !== "approve") {
			const denied = await oauth.denyConsent(c.req.raw, handle);
			return new Response(null, { status: 302, headers: denied.headers });
		}
		const approved = await oauth.approveConsent(c.req.raw, handle);
		const verifier = randomVerifier();
		const { state, headers } = await oauth.beginUpstream(approved.request, {
			data: { verifier },
			headers: approved.headers,
		});
		const url = new URL(ETSY_CONNECT_URL);
		url.searchParams.set("response_type", "code");
		url.searchParams.set("client_id", c.env.ETSY_KEYSTRING);
		url.searchParams.set("redirect_uri", new URL("/callback", c.req.url).href);
		url.searchParams.set("scope", ETSY_SCOPES.join(" "));
		url.searchParams.set("state", state);
		url.searchParams.set("code_challenge", await s256(verifier));
		url.searchParams.set("code_challenge_method", "S256");
		// Etsy expects spaces in `scope` as %20.
		headers.set("Location", url.href.replace(/\+/g, "%20"));
		return new Response(null, { status: 302, headers });
	} catch (e) {
		return handleAuthError(e);
	}
});

app.get("/callback", async (c) => {
	const oauth = c.env.OAUTH_PROVIDER;
	let resumed;
	try {
		resumed = await oauth.finishUpstream<{ verifier: string }>(c.req.raw);
	} catch (e) {
		return handleAuthError(e);
	}
	const { request: original, data, headers } = resumed;
	const params = new URL(c.req.url).searchParams;
	const code = params.get("code");
	if (params.get("error") || !code) {
		headers.set("Location", authorizationErrorRedirect(original, "access_denied"));
		return new Response(null, { status: 302, headers });
	}

	try {
		const tokens = await exchangeCode(c.env, code, data.verifier, new URL("/callback", c.req.url).href);
		const me = await whoAmI(c.env, tokens.access_token);

		// Only one Etsy account may use this connector: the first one to sign in.
		const owner = await c.env.OAUTH_KV.get(OWNER_KEY);
		if (owner && owner !== me.userId) {
			return errorPage("This connector is already linked to a different Etsy account.", 403);
		}
		if (!owner) await c.env.OAUTH_KV.put(OWNER_KEY, me.userId);

		await saveTokens(c.env, me.userId, tokens);
		const { redirectTo } = await oauth.completeAuthorization({
			request: original,
			userId: me.userId,
			metadata: { label: me.shopName },
			scope: original.scope,
			props: { userId: me.userId, shopId: me.shopId, shopName: me.shopName } satisfies Props,
		});
		headers.set("Location", redirectTo);
		return new Response(null, { status: 302, headers });
	} catch (e) {
		if (e instanceof EtsyError) return errorPage(e.message, 502);
		throw e;
	}
});

// ---- Upload API used by /upload.html -------------------------------------------------

async function uploadFor(c: { env: Bindings; req: { param: (k: string) => string } }) {
	const id = await verifyUploadToken(c.env, c.req.param("token"));
	if (!id) return { error: "This upload link is invalid or has expired. Ask Claude for a new one." };
	const rec = await getUpload(c.env, id);
	if (!rec) return { error: "Upload not found. Ask Claude for a new link." };
	if (rec.status === "used") return { error: "These files were already used for a listing. Ask Claude for a new link." };
	return { rec };
}

app.get("/api/upload/:token", async (c) => {
	const r = await uploadFor(c);
	if ("error" in r) return c.json({ error: r.error }, 400);
	const { id, status, files, mockups } = r.rec;
	return c.json({
		id,
		status,
		limits: { maxFiles: MAX_FILES, maxFileBytes: MAX_FILE_BYTES, maxMockups: MAX_MOCKUPS },
		files: files.map((f) => ({ name: f.name, size: f.size })),
		mockups: mockups.length,
	});
});

// Raw body PUTs so large files stream straight into R2.
app.put("/api/upload/:token/:kind/:index", async (c) => {
	const r = await uploadFor(c);
	if ("error" in r) return c.json({ error: r.error }, 400);
	const kind = c.req.param("kind");
	const index = Number(c.req.param("index"));
	const length = Number(c.req.header("content-length") ?? 0);
	const type = c.req.header("content-type") ?? "application/octet-stream";

	let key: string;
	let limit: number;
	if (kind === "file" && index >= 0 && index < MAX_FILES) {
		const name = safeName(c.req.query("name") ?? `file-${index}`);
		key = `uploads/${r.rec.id}/files/${index}-${name}`;
		limit = MAX_FILE_BYTES;
	} else if (kind === "mockup" && index >= 0 && index < MAX_MOCKUPS) {
		key = `uploads/${r.rec.id}/mockups/${index}.jpg`;
		limit = MAX_IMAGE_BYTES;
	} else if (kind === "preview" && index === 0) {
		key = `uploads/${r.rec.id}/preview.jpg`;
		limit = MAX_IMAGE_BYTES;
	} else {
		return c.json({ error: "Unknown upload slot" }, 400);
	}
	if (!length || length > limit) {
		return c.json({ error: `File is too large (limit ${Math.round(limit / 1024 / 1024)}MB)` }, 413);
	}
	if (!c.req.raw.body) return c.json({ error: "Empty body" }, 400);
	await c.env.FILES.put(key, c.req.raw.body, { httpMetadata: { contentType: type } });
	return c.json({ key });
});

app.post("/api/upload/:token/finish", async (c) => {
	const r = await uploadFor(c);
	if ("error" in r) return c.json({ error: r.error }, 400);
	const body = await c.req.json<{
		files: { key: string; name: string }[];
		mockups: { key: string; label: string }[];
		preview?: { key: string };
		notes?: string;
	}>();
	const prefix = `uploads/${r.rec.id}/`;
	const check = async (key: string): Promise<{ key: string; size: number; type: string } | null> => {
		if (!key.startsWith(prefix)) return null;
		const head = await c.env.FILES.head(key);
		return head ? { key, size: head.size, type: head.httpMetadata?.contentType ?? "application/octet-stream" } : null;
	};

	const files: StoredFile[] = [];
	for (const f of (body.files ?? []).slice(0, MAX_FILES)) {
		const h = await check(f.key);
		if (!h) return c.json({ error: `Missing file ${f.name}` }, 400);
		files.push({ ...h, name: safeName(f.name) });
	}
	if (!files.length) return c.json({ error: "Add at least one file" }, 400);

	const mockups = [];
	for (const m of (body.mockups ?? []).slice(0, MAX_MOCKUPS)) {
		const h = await check(m.key);
		if (!h) return c.json({ error: `Missing mockup ${m.label}` }, 400);
		mockups.push({ ...h, name: `${safeName(m.label)}.jpg`, label: String(m.label).slice(0, 80) });
	}
	const previewHead = body.preview ? await check(body.preview.key) : null;

	await putUpload(c.env, {
		...r.rec,
		status: "ready",
		files,
		mockups,
		preview: previewHead ? { ...previewHead, name: "preview.jpg" } : undefined,
		notes: body.notes?.slice(0, 2000),
	});
	return c.json({ id: r.rec.id, ok: true });
});
