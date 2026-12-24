/** The HTTP API used by /upload.html. Every route is authorized by the signed link token. */
import { Hono } from "hono";
import { z } from "zod";
import { isClaimed, type StoredFile } from "./upload-store";
import {
	MAX_FILE_BYTES,
	MAX_FILES,
	MAX_IMAGE_BYTES,
	MAX_MOCKUPS,
	safeName,
	uploadStore,
	verifyUploadToken,
} from "./uploads";

export const uploadApi = new Hono<{ Bindings: Env }>();

const USED = "These files were already used for a listing. Ask Claude for a new link.";

async function uploadFor(env: Env, token: string) {
	const id = await verifyUploadToken(env, token);
	if (!id) return { error: "This upload link is invalid or has expired. Ask Claude for a new one." };
	const rec = await uploadStore(env, id).get();
	if (!rec) return { error: "Upload not found. Ask Claude for a new link." };
	if (rec.status === "used" || isClaimed(rec)) return { error: USED };
	return { rec };
}

uploadApi.get("/:token", async (c) => {
	const r = await uploadFor(c.env, c.req.param("token"));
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
uploadApi.put("/:token/:kind/:index", async (c) => {
	const r = await uploadFor(c.env, c.req.param("token"));
	if ("error" in r) return c.json({ error: r.error }, 400);
	const kind = c.req.param("kind");
	const index = Number(c.req.param("index"));
	const length = Number(c.req.header("content-length") ?? 0);
	const type = c.req.header("content-type") ?? "application/octet-stream";
	const slot = (max: number) => Number.isInteger(index) && index >= 0 && index < max;

	let key: string;
	let limit: number;
	if (kind === "file" && slot(MAX_FILES)) {
		key = `uploads/${r.rec.id}/files/${index}-${safeName(c.req.query("name") ?? `file-${index}`)}`;
		limit = MAX_FILE_BYTES;
	} else if (kind === "mockup" && slot(MAX_MOCKUPS)) {
		key = `uploads/${r.rec.id}/mockups/${index}.jpg`;
		limit = MAX_IMAGE_BYTES;
	} else if (kind === "preview" && slot(1)) {
		key = `uploads/${r.rec.id}/preview.jpg`;
		limit = MAX_IMAGE_BYTES;
	} else {
		return c.json({ error: "Unknown upload slot" }, 400);
	}
	if (!length || !c.req.raw.body) return c.json({ error: "Empty file" }, 400);
	if (length > limit) {
		return c.json({ error: `File is too large (limit ${Math.round(limit / 1024 / 1024)}MB)` }, 413);
	}
	await c.env.FILES.put(key, c.req.raw.body, { httpMetadata: { contentType: type } });
	return c.json({ key });
});

const finishBody = z.object({
	files: z.array(z.object({ key: z.string(), name: z.string() })).min(1, "Add at least one file").max(MAX_FILES),
	mockups: z.array(z.object({ key: z.string(), label: z.string() })).max(MAX_MOCKUPS).default([]),
	preview: z.object({ key: z.string() }).optional(),
	notes: z.string().optional(),
});

uploadApi.post("/:token/finish", async (c) => {
	const r = await uploadFor(c.env, c.req.param("token"));
	if ("error" in r) return c.json({ error: r.error }, 400);
	const parsed = finishBody.safeParse(await c.req.json().catch(() => null));
	if (!parsed.success) return c.json({ error: parsed.error.issues[0].message }, 400);
	const body = parsed.data;

	const prefix = `uploads/${r.rec.id}/`;
	const check = async (key: string): Promise<Omit<StoredFile, "name"> | null> => {
		if (!key.startsWith(prefix)) return null;
		const head = await c.env.FILES.head(key);
		return head ? { key, size: head.size, type: head.httpMetadata?.contentType ?? "application/octet-stream" } : null;
	};

	const files: StoredFile[] = [];
	for (const f of body.files) {
		const head = await check(f.key);
		if (!head) return c.json({ error: `Missing file ${f.name}` }, 400);
		files.push({ ...head, name: safeName(f.name) });
	}

	const mockups = [];
	for (const m of body.mockups) {
		const head = await check(m.key);
		if (!head) return c.json({ error: `Missing mockup ${m.label}` }, 400);
		mockups.push({ ...head, name: `${safeName(m.label)}.jpg`, label: m.label.slice(0, 80) });
	}
	const previewHead = body.preview ? await check(body.preview.key) : null;

	const saved = await uploadStore(c.env, r.rec.id).markReady({
		files,
		mockups,
		preview: previewHead ? { ...previewHead, name: "preview.jpg" } : undefined,
		notes: body.notes?.slice(0, 2000),
	});
	if (!saved) return c.json({ error: USED }, 400);
	return c.json({ id: r.rec.id, ok: true });
});
