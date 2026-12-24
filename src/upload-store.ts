import { DurableObject } from "cloudflare:workers";

export const RECORD_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** A claim older than this is assumed to belong to a request that died. */
export const CLAIM_TIMEOUT_MS = 5 * 60 * 1000;

export type StoredFile = { key: string; name: string; size: number; type: string };

export type UploadRecord = {
	id: string;
	userId: string;
	createdAt: number;
	status: "pending" | "ready" | "creating" | "used";
	files: StoredFile[];
	mockups: (StoredFile & { label: string })[];
	preview?: StoredFile;
	notes?: string;
	listingIds?: number[];
	claimedAt?: number;
};

export type UploadContents = Pick<UploadRecord, "files" | "mockups" | "preview" | "notes">;

/**
 * One instance per upload. The browser writes the record and Claude reads it moments later,
 * so it needs to be strongly consistent. State changes are methods so they stay atomic.
 */
export class UploadStore extends DurableObject<Env> {
	private read() {
		return this.ctx.storage.get<UploadRecord>("record");
	}

	private write(record: UploadRecord) {
		return this.ctx.storage.put("record", record);
	}

	async create(record: UploadRecord): Promise<void> {
		await this.write(record);
		await this.ctx.storage.setAlarm(record.createdAt + RECORD_TTL_MS);
	}

	async get(): Promise<UploadRecord | null> {
		return (await this.read()) ?? null;
	}

	/** Records what the browser uploaded. Refused once a listing is being made from it. */
	async markReady(contents: UploadContents): Promise<boolean> {
		const record = await this.read();
		if (!record || record.status === "used" || isClaimed(record)) return false;
		await this.write({ ...record, ...contents, status: "ready" });
		return true;
	}

	/** Reserves a finished upload so two requests can't make two listings from it. */
	async claim(): Promise<boolean> {
		const record = await this.read();
		if (!record || record.status === "pending" || record.status === "used" || isClaimed(record)) return false;
		await this.write({ ...record, status: "creating", claimedAt: Date.now() });
		return true;
	}

	async release(): Promise<void> {
		const record = await this.read();
		if (record?.status === "creating") await this.write({ ...record, status: "ready" });
	}

	async complete(listingId: number): Promise<void> {
		const record = await this.read();
		if (record) await this.write({ ...record, status: "used", listingIds: [...(record.listingIds ?? []), listingId] });
	}

	async alarm(): Promise<void> {
		await this.ctx.storage.deleteAll();
	}
}

export function isClaimed(record: UploadRecord): boolean {
	return record.status === "creating" && Date.now() - (record.claimedAt ?? 0) < CLAIM_TIMEOUT_MS;
}
