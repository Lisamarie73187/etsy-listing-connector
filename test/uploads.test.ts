import { runDurableObjectAlarm } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { newId, signUploadToken, uploadStore, verifyUploadToken } from "../src/uploads";

async function newUpload() {
	const id = newId();
	await uploadStore(env, id).create({
		id,
		userId: "1",
		createdAt: Date.now(),
		status: "pending",
		files: [],
		mockups: [],
	});
	return { id, token: await signUploadToken(env, id) };
}

const call = (path: string, init?: RequestInit) => exports.default.fetch(`https://example.com/api/upload/${path}`, init);
const put = (path: string, body: string) =>
	call(path, { method: "PUT", body, headers: { "content-length": String(body.length) } });
const finish = (token: string, body: unknown) =>
	call(`${token}/finish`, { method: "POST", body: JSON.stringify(body) });

describe("upload tokens", () => {
	it("accepts its own token and rejects altered or expired ones", async () => {
		const token = await signUploadToken(env, "abc");
		const [id, exp, sig] = token.split(".");
		expect(await verifyUploadToken(env, token)).toBe("abc");
		expect(await verifyUploadToken(env, `other.${exp}.${sig}`)).toBeNull();
		expect(await verifyUploadToken(env, `${id}.${Number(exp) + 60}.${sig}`)).toBeNull();
		expect(await verifyUploadToken(env, `${id}.1.${sig}`)).toBeNull();
		expect(await verifyUploadToken(env, "nonsense")).toBeNull();
	});
});

describe("upload API", () => {
	it("stores files and marks the upload ready", async () => {
		const { id, token } = await newUpload();
		const stored = await put(`${token}/file/0?name=art.pdf`, "pdf");
		const { key } = await stored.json<{ key: string }>();
		expect((await finish(token, { files: [{ key, name: "art.pdf" }] })).status).toBe(200);
		expect(await uploadStore(env, id).get()).toMatchObject({ status: "ready", files: [{ name: "art.pdf", size: 3 }] });
	});

	it("refuses bad tokens, unknown slots and other uploads' files", async () => {
		const { token } = await newUpload();
		expect((await call("bad.token.here")).status).toBe(400);
		expect((await put(`${token}/file/5`, "x")).status).toBe(400);
		expect((await put(`${token}/file/1.5`, "x")).status).toBe(400);
		expect((await finish(token, { files: [{ key: "uploads/someone-else/files/0-a", name: "a" }] })).status).toBe(400);
	});

	it("answers a malformed finish request with 400", async () => {
		const { token } = await newUpload();
		expect((await finish(token, { files: "nope" })).status).toBe(400);
		expect((await call(`${token}/finish`, { method: "POST", body: "{" })).status).toBe(400);
	});
});

describe("UploadStore", () => {
	const ready = { files: [], mockups: [] };

	it("lets only one request claim an upload", async () => {
		const { id } = await newUpload();
		const store = uploadStore(env, id);
		expect(await store.claim()).toBe(false); // nothing uploaded yet
		await store.markReady(ready);
		expect(await Promise.all([store.claim(), store.claim()])).toEqual([true, false]);
		expect(await store.markReady(ready)).toBe(false);
		await store.release();
		expect(await store.claim()).toBe(true);
		await store.complete(42);
		expect(await store.claim()).toBe(false);
		expect(await store.get()).toMatchObject({ status: "used", listingIds: [42] });
	});

	it("deletes the record when it expires", async () => {
		const { id } = await newUpload();
		expect(await runDurableObjectAlarm(uploadStore(env, id))).toBe(true);
		expect(await uploadStore(env, id).get()).toBeNull();
	});
});
