// Wire schema mirrored from Dashboard 7bc5165.
import { createHash } from "node:crypto";
import { z } from "zod";

export const documentCapabilities = ["leased-document", "stage-publication", "complete-staged"] as const;
export type DocumentCapability = typeof documentCapabilities[number];
export const publicationChunkLimit = 3_999_999;
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const documentLease = z.strictObject({
  lease: z.uuid(), workspaceId: z.uuid(), documentId: z.uuid(), versionId: z.uuid(), jobId: z.uuid(),
  attempt: z.int().min(1).max(3), heartbeatMs: z.int().min(1000).max(30000),
});
export type DocumentLease = z.infer<typeof documentLease>;
export const passageRecord = z.strictObject({
  ordinal: z.int().min(0).max(249), body: z.string().min(1).max(16000).refine((text) => text.trim().length > 0),
  pageNumber: z.int().positive().max(999999999).nullable(),
  embedding: z.array(z.number().min(-1000000).max(1000000)).length(1536).refine((values) => values.some((value) => value !== 0)),
});
export const stagePublication = z.strictObject({
  lease: documentLease, index: z.int().min(0).max(31), records: z.array(passageRecord).min(1).max(250), sha256,
});
export const completeStaged = z.strictObject({
  lease: documentLease, chunkCount: z.int().min(1).max(32), passageCount: z.int().min(1).max(250),
  model: z.string().trim().min(1).max(150), contentSha256: sha256, manifestSha256: sha256,
});
export const transferDescriptor = z.strictObject({
  workspaceId: z.uuid(), documentId: z.uuid(), versionId: z.uuid(), jobId: z.uuid(), leaseId: z.uuid(),
  attempt: z.int().min(1).max(3), ticket: z.string().regex(/^[a-f0-9]{128}$/),
  expiresAt: z.iso.datetime(), size: z.int().min(1).max(20 * 1024 * 1024), sha256,
  mime: z.string().max(120).regex(/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/),
});
export const stageAck = z.strictObject({ ok: z.literal(true), index: z.int().min(0).max(31) });
export const stagedResult = z.strictObject({ jobId: z.uuid(), status: z.enum(["succeeded", "failed"]) });

export function canonicalPassages(records: z.infer<typeof passageRecord>[]) {
  return JSON.stringify(records.map(({ ordinal, body, pageNumber, embedding }) => ({ ordinal, body, pageNumber, embedding })));
}

export type PublicationRecord = z.infer<typeof passageRecord>;
type PublicationChunk = z.infer<typeof stagePublication>;

export class PublicationChunks {
  readonly digests: string[] = [];
  private pending: PublicationRecord[] = [];
  private pendingBytes = 2;
  private totalBytes = 0;

  private readonly lease: DocumentLease;

  constructor(lease: DocumentLease) { this.lease = lease; }

  add(record: PublicationRecord, bytes: number): PublicationChunk | undefined {
    const full = this.pending.length && !this.fits(bytes) ? this.flush() : undefined;
    if (!this.fits(bytes)) throw new Error("Passage exceeds stage request limit");
    this.pendingBytes += bytes + Number(this.pending.length > 0);
    this.pending.push(record);
    return full;
  }

  flush(): PublicationChunk | undefined {
    if (!this.pending.length) return;
    this.totalBytes += this.pendingBytes;
    if (this.totalBytes > 32_000_000 || this.digests.length >= 32) throw new Error("Staging limit exceeded");
    const canonical = canonicalPassages(this.pending);
    const sha256 = createHash("sha256").update(canonical).digest("hex");
    const chunk = stagePublication.parse({ lease: this.lease, index: this.digests.length, records: this.pending, sha256 });
    this.digests.push(sha256);
    this.pending = [];
    this.pendingBytes = 2;
    return chunk;
  }

  private fits(bytes: number) {
    const envelope = { lease: this.lease, index: this.digests.length, records: [], sha256: "0".repeat(64) };
    return Buffer.byteLength(JSON.stringify(envelope)) + this.pendingBytes - 2 +
      Number(this.pending.length > 0) + bytes <= publicationChunkLimit;
  }
}

export function chunkPublication(lease: DocumentLease, records: PublicationRecord[]) {
  const builder = new PublicationChunks(lease);
  const chunks: PublicationChunk[] = [];
  for (const record of records) {
    const { ordinal, body, pageNumber, embedding } = record;
    const ready = builder.add(record, Buffer.byteLength(JSON.stringify({ ordinal, body, pageNumber, embedding })));
    if (ready) chunks.push(ready);
  }
  const last = builder.flush();
  if (last) chunks.push(last);
  return chunks;
}
