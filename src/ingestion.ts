import { createHash } from "node:crypto";
import { z } from "zod";
import { extractDocument } from "./extraction.ts";
import { InvalidDocument, leaseSchema, matchesLease, vector, type Broker, type BrokerCapability, type Lease } from "./broker.ts";
import { chunkPublication, completeStaged, documentLease, stageAck, stagedResult } from "./document-transport.ts";
import { Fault, type KnowledgeRequest } from "./security.ts";

const ack = z.strictObject({ ok: z.literal(true) });
const publication = z.strictObject({ jobId: z.uuid(), status: z.enum(["succeeded","failed"]) });
const failure = z.strictObject({ jobId: z.uuid(), status: z.enum(["queued", "failed"]) });
const embeddings = z.strictObject({ model: z.string().trim().min(1).max(150), vectors: z.array(vector).min(1).max(8) });
const publicationLimit = 4_000_000;

export async function ingest(request: KnowledgeRequest, capability: string, broker: Broker, capabilities: readonly BrokerCapability[] = []) {
  const lease = await broker.call(capability, "claim", request.payload, leaseSchema);
  if (!matchesLease(lease, request)) throw new Fault("CONFLICT", 409);

  const leased = capabilities.includes("leased-document");
  const staged = leased && capabilities.includes("stage-publication") && capabilities.includes("complete-staged");
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]);
  let pendingHeartbeat: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (pendingHeartbeat || signal.aborted) return;
    pendingHeartbeat = broker.call(capability, "heartbeat", { lease }, ack, signal)
      .then(() => undefined, (error: unknown) => controller.abort(error))
      .finally(() => { pendingHeartbeat = undefined; });
  }, lease.heartbeatMs);
  let publishing = false;

  try {
    const { bytes, mime } = await broker.document(capability, lease, signal, leased);
    const passages = await extractDocument(bytes, mime, signal);
    const contentSha256 = createHash("sha256").update(bytes).digest("hex");
    const records = [];
    let model: string | undefined;
    let publicationBytes = 0;
    for (let offset = 0; offset < passages.length; offset += 8) {
      signal.throwIfAborted();
      const batch = passages.slice(offset, offset + 8);
      const result = await broker.call(capability, "embed", { lease, offset, inputs: batch.map(({ body }) => body) }, embeddings, signal);
      if (result.vectors.length !== batch.length || (model && model !== result.model))
        throw new Fault("PROVIDER_UNAVAILABLE", 503, true);
      if (!model) {
        model = result.model;
        publicationBytes = Buffer.byteLength(JSON.stringify({ lease, model, passages: [], contentSha256 }));
      }
      const converted = batch.map((passage, index) => ({
        ...passage, ordinal: offset + index, embedding: result.vectors[index].map((value) => Number(value.toPrecision(6))),
      }));
      for (const record of converted) {
        publicationBytes += Buffer.byteLength(JSON.stringify(record)) + Number(records.length > 0);
        if (!staged && publicationBytes > publicationLimit) throw new InvalidDocument("invalid_document");
        records.push(record);
      }
    }
    const publicationBody = { lease, model, passages: records, contentSha256 };
    let stagedBody: z.infer<typeof completeStaged> | undefined;
    if (publicationBytes > publicationLimit) {
      const chunks = chunkPublication(documentLease.parse(lease), records);
      for (const chunk of chunks) {
        const delivery = () => broker.call(capability, "stage-publication", chunk, stageAck, signal);
        const reply = await retryAcknowledgement(delivery, signal);
        if (reply.index !== chunk.index) throw new Fault("CONFLICT", 409);
      }
      stagedBody = completeStaged.parse({ lease, chunkCount: chunks.length, passageCount: records.length, model, contentSha256,
        manifestSha256: createHash("sha256").update(JSON.stringify(chunks.map(({ sha256 }) => sha256))).digest("hex") });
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
      () => broker.call(capability, "complete-staged", stagedBody, stagedResult, signal), signal) :
      await broker.call(capability, "complete", publicationBody, publication, signal);
    return requireJob(result, lease);
  } catch (error) {
    clearInterval(timer);
    await pendingHeartbeat;
    // An ambiguous publication result is recovered via broker idempotency/status. Never overwrite it with failure.
    if (publishing || controller.signal.aborted || (error instanceof Fault && [401, 403, 409].includes(error.status))) throw error;
    const errorCode = error instanceof InvalidDocument ? error.code :
      error instanceof Fault && error.code === "PROVIDER_UNAVAILABLE" ? "provider_unavailable" : "processing_failed";
    return requireJob(await broker.call(capability, "fail", { lease, errorCode }, failure), lease);
  } finally {
    clearInterval(timer);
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
    return call();
  }
}
