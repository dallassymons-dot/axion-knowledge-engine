import { createHash } from "node:crypto";
import { z } from "zod";
import { extractDocument } from "./extraction.ts";
import { InvalidDocument, leaseSchema, matchesLease, vector, type Broker, type BrokerCapability, type Lease } from "./broker.ts";
import { PublicationChunks, type PublicationRecord, completeStaged, documentLease, stageAck, stagedResult } from "./document-transport.ts";
import { measured } from "./operations.ts";
import { Fault, type KnowledgeRequest } from "./security.ts";

const ack = z.strictObject({ ok: z.literal(true) });
const publication = z.strictObject({ jobId: z.uuid(), status: z.enum(["succeeded","failed"]) });
const failure = z.strictObject({ jobId: z.uuid(), status: z.enum(["queued", "failed"]) });
const embeddings = z.strictObject({ model: z.string().trim().min(1).max(150), vectors: z.array(vector).min(1).max(8) });
const publicationLimit = 4_000_000;

export async function ingest(request: KnowledgeRequest, capability: string, broker: Broker, capabilities: readonly BrokerCapability[] = [], cancellation?: AbortSignal) {
  const lease = await measured("claim", () => broker.call(capability, "claim", request.payload, leaseSchema, cancellation));
  if (!matchesLease(lease, request)) throw new Fault("CONFLICT", 409);

  const leased = capabilities.includes("leased-document");
  const staged = leased && capabilities.includes("stage-publication") && capabilities.includes("complete-staged");
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180000), ...(cancellation ? [cancellation] : [])]);
  let pendingHeartbeat: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (pendingHeartbeat || signal.aborted) return;
    pendingHeartbeat = broker.call(capability, "heartbeat", { lease }, ack, signal)
      .then(() => undefined, (error: unknown) => controller.abort(error))
      .finally(() => { pendingHeartbeat = undefined; });
  }, lease.heartbeatMs);
  let publishing = false;

  try {
    const { passages, contentSha256 } = await readPassages();
    const records: { record: PublicationRecord; bytes: number }[] = [];
    let model: string | undefined;
    let publicationBytes = 0;
    let builder: PublicationChunks | undefined;

    async function stage(chunk?: ReturnType<PublicationChunks["flush"]>) {
      if (!chunk) return;
      const delivery = () => measured("publication", () => broker.call(capability, "stage-publication", chunk, stageAck, signal));
      const reply = await retryAcknowledgement(delivery, signal);
      if (reply.index !== chunk.index) throw new Fault("CONFLICT", 409);
    }

    for (let offset = 0; offset < passages.length; offset += 8) {
      signal.throwIfAborted();
      const batch = passages.slice(offset, offset + 8);
      const result = await measured("embed", () => broker.call(capability, "embed", { lease, offset, inputs: batch.map(({ body }) => body) }, embeddings, signal));
      if (result.vectors.length !== batch.length || (model && model !== result.model))
        throw new Fault("PROVIDER_UNAVAILABLE", 503, true);
      if (!model) {
        model = result.model;
        publicationBytes = Buffer.byteLength(JSON.stringify({ lease, model, passages: [], contentSha256 }));
      }
      for (const [index, { body, pageNumber }] of batch.entries()) {
        const record = { ordinal: offset + index, body, pageNumber,
          embedding: result.vectors[index].map((value) => Number(value.toPrecision(6))) };
        const bytes = Buffer.byteLength(JSON.stringify(record));
        if (builder) {
          const chunk = builder.add(record, bytes);
          if (chunk) await stage(chunk);
          continue;
        }
        publicationBytes += bytes + Number(records.length > 0);
        records.push({ record, bytes });
        if (publicationBytes <= publicationLimit) continue;
        if (!staged) throw new InvalidDocument("invalid_document");
        builder = new PublicationChunks(documentLease.parse(lease));
        for (const pending of records) {
          const chunk = builder.add(pending.record, pending.bytes);
          if (chunk) await stage(chunk);
        }
        records.length = 0;
      }
    }
    let stagedBody: z.infer<typeof completeStaged> | undefined;
    if (builder) {
      await stage(builder.flush());
      stagedBody = completeStaged.parse({ lease, chunkCount: builder.digests.length, passageCount: passages.length, model, contentSha256,
        manifestSha256: createHash("sha256").update(JSON.stringify(builder.digests)).digest("hex") });
    }
    clearInterval(timer);
    await pendingHeartbeat;
    signal.throwIfAborted();
    try {
      await broker.call(capability, "heartbeat", { lease }, ack, signal);
    } catch (error) {
      controller.abort(error);
      throw error;
    }
    publishing = true;
    // One broker transaction owns publication and verifies the current lease at commit.
    const result = stagedBody ? await retryAcknowledgement(
      () => measured("publication", () => broker.call(capability, "complete-staged", stagedBody, stagedResult, signal)), signal) :
      await measured("publication", () => broker.call(capability, "complete", {
        lease, model, passages: records.map(({ record }) => record), contentSha256,
      }, publication, signal));
    return requireJob(result, lease);
  } catch (error) {
    clearInterval(timer);
    await pendingHeartbeat;
    // An ambiguous publication result is recovered via broker idempotency/status. Never overwrite it with failure.
    if (publishing || cancellation?.aborted || controller.signal.aborted || (error instanceof Fault && [401, 403, 409, 429].includes(error.status))) throw error;
    const errorCode = error instanceof InvalidDocument ? error.code :
      error instanceof Fault && error.code === "PROVIDER_UNAVAILABLE" ? "provider_unavailable" : "processing_failed";
    return requireJob(await broker.call(capability, "fail", { lease, errorCode }, failure), lease);
  } finally {
    clearInterval(timer);
  }

  async function readPassages() {
    const { bytes, mime } = await measured("transfer", () => broker.document(capability, lease, signal, leased));
    const contentSha256 = createHash("sha256").update(bytes).digest("hex");
    const passages = await measured("extract", () => extractDocument(bytes, mime, signal, broker.ownsDocumentBuffer));
    return { passages, contentSha256 };
  }
}

function requireJob<T extends { jobId: string }>(result: T, lease: Lease): T {
  if (result.jobId !== lease.jobId) throw new Fault("CONFLICT", 409);
  return result;
}

async function retryAcknowledgement<T>(call: () => Promise<T>, signal: AbortSignal): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (signal.aborted || !(error instanceof Fault) || error.status !== 502 || !error.retryable) throw error;
    return measured("retry", call);
  }
}
