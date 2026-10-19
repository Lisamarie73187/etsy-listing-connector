/**
 * Uploads: the browser page at /upload.html sends the digital files and the mockups it
 * rendered to R2. Each upload is created by the `get_upload_link` tool, which signs a
 * short-lived token so only links Claude handed out can write.
 */

export const UPLOAD_TTL_SECONDS = 60 * 60 * 24; // link valid 24h
export const MAX_FILES = 5; // Etsy allows up to 5 files per digital listing
export const MAX_FILE_BYTES = 20 * 1024 * 1024; // 20MB each, Etsy's limit
export const MAX_MOCKUPS = 10;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export type StoredFile = { key: string; name: string; size: number; type: string };

export type UploadRecord = {
	id: string;
	userId: string;
	createdAt: number;
	status: "pending" | "ready" | "used";
	files: StoredFile[];
	mockups: (StoredFile & { label: string })[];
	preview?: StoredFile;
	notes?: string;
	listingIds?: number[];
};

export const uploadKey = (id: string) => `upload:${id}`;

export async function getUpload(env: Env, id: string): Promise<UploadRecord | null> {
	const raw = await env.OAUTH_KV.get(uploadKey(id));
	return raw ? (JSON.parse(raw) as UploadRecord) : null;
}

export async function putUpload(env: Env, rec: UploadRecord) {
	await env.OAUTH_KV.put(uploadKey(rec.id), JSON.stringify(rec), {
		expirationTtl: 60 * 60 * 24 * 30, // metadata kept 30 days
	});
}

function b64url(bytes: ArrayBuffer | Uint8Array): string {
	const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	let s = "";
	for (const b of arr) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(secret: string, data: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	return b64url(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
}

export function newId(): string {
	return b64url(crypto.getRandomValues(new Uint8Array(9)));
}

export async function signUploadToken(env: Env, id: string): Promise<string> {
	const exp = Math.floor(Date.now() / 1000) + UPLOAD_TTL_SECONDS;
	return `${id}.${exp}.${await hmac(env.APP_SECRET, `upload:${id}.${exp}`)}`;
}

/** Returns the upload id if the token is genuine and unexpired. */
export async function verifyUploadToken(env: Env, token: string): Promise<string | null> {
	const [id, exp, sig] = token.split(".");
	if (!id || !exp || !sig) return null;
	if (Number(exp) < Date.now() / 1000) return null;
	const expected = await hmac(env.APP_SECRET, `upload:${id}.${exp}`);
	if (expected.length !== sig.length) return null;
	let diff = 0;
	for (let i = 0; i < sig.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
	return diff === 0 ? id : null;
}

export function base64(bytes: ArrayBuffer): string {
	const arr = new Uint8Array(bytes);
	let s = "";
	const chunk = 0x8000;
	for (let i = 0; i < arr.length; i += chunk) {
		s += String.fromCharCode(...arr.subarray(i, i + chunk));
	}
	return btoa(s);
}

export function safeName(name: string): string {
	return name.replace(/[^\w.\- ()]+/g, "_").slice(0, 120) || "file";
}
