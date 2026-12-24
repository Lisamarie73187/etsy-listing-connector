/**
 * Uploads: the browser page at /upload.html sends the digital files and the mockups it
 * rendered to R2. Each upload is created by the `get_upload_link` tool, which signs a
 * short-lived token so only links Claude handed out can write.
 */
import { base64url } from "./encoding";

export const UPLOAD_TTL_SECONDS = 60 * 60 * 24; // link valid 24h
export const MAX_FILES = 5; // Etsy allows up to 5 files per digital listing
export const MAX_FILE_BYTES = 20 * 1024 * 1024; // 20MB each, Etsy's limit
export const MAX_MOCKUPS = 10;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export const uploadStore = (env: Env, id: string) => env.UPLOADS.getByName(id);

async function hmac(secret: string, data: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	return base64url(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
}

export function newId(): string {
	return base64url(crypto.getRandomValues(new Uint8Array(9)));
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

export function safeName(name: string): string {
	return name.replace(/[^\w.\- ()]+/g, "_").slice(0, 120) || "file";
}
