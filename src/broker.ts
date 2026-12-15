import { z } from "zod";
import { createHash } from "node:crypto";
import { measured } from "./operations.ts";
import { citation } from "./contract.ts";
import { collectBytes, collectExactBytes, Fault, type KnowledgeRequest } from "./security.ts";

import { brokerV2Operations, type BrokerV2Operation, type RetrievedEvidence } from "./broker-v2.ts";

import { documentCapabilities, transferDescriptor as d72Descriptor, type DocumentCapability } from "./document-transport.ts";

export type BrokerCapability = BrokerV2Operation | DocumentCapability;
export const documentLimit = 20 * 1024 * 1024;
export const excerpt = citation.extend({ excerpt: z.string().trim().min(1).max(16000) });
export type Excerpt = z.infer<typeof excerpt> & { metadata?: RetrievedEvidence["metadata"] };
export const processingError = z.enum(["invalid_document", "unsupported_format", "provider_unavailable", "processing_failed"]);
export const status = z.enum(["queued", "processing", "succeeded", "failed"]);
export const vector = z.array(z.number().finite()).length(1536).refine((v) => v.some((n) => n !== 0));

const scopedToken = z.string().min(16).max(4096).regex(/^[A-Za-z0-9._~+/=-]+$/);
export const admissionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("accepted"), capability: scopedToken, capabilities: z.array(z.enum([...brokerV2Operations, ...documentCapabilities])).max(6).optional() }),
  z.strictObject({ kind: z.literal("replayed"), response: z.unknown(), httpStatus: z.int().min(200).max(599) }),
]);

export const leaseSchema = z.strictObject({
  lease: scopedToken, workspaceId: z.uuid(), documentId: z.uuid(), versionId: z.uuid(),
  jobId: z.uuid(), attempt: z.int().min(1).max(3), heartbeatMs: z.int().min(1000).max(20000),
});

export type Admission = z.infer<typeof admissionSchema>;
export type Lease = z.infer<typeof leaseSchema>;
export type Broker = {
  // HTTP document bytes are freshly allocated and can be moved after hashing.
  readonly ownsDocumentBuffer?: boolean;
  admit(assertion: string, raw: Buffer, operation?: KnowledgeRequest["operation"], signal?: AbortSignal): Promise<Admission>;
  call<T>(capability: string, route: BrokerRoute, input: unknown, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T>;
  document(capability: string, lease: Lease, signal: AbortSignal, requireLeased?: boolean): Promise<{ mime: string; bytes: Buffer }>;
};

const transferType = "application/vnd.axion.leased-document+json";
const transferDescriptor = z.strictObject({
  workspaceId: z.uuid(), documentId: z.uuid(), versionId: z.uuid(), jobId: z.uuid(),
  leaseId: scopedToken, attempt: z.int().min(1).max(3), ticket: scopedToken,
  expiresAt: z.iso.datetime(), size: z.int().positive().max(documentLimit),
  sha256: z.string().regex(/^[a-f0-9]{64}$/), mime: z.string().regex(/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/).max(120),
});

type BrokerRoute = BrokerV2Operation | "stage-publication" | "complete-staged" | "claim" | "heartbeat" | "complete" | "fail" | "status" | "retrieve" | "trusted-match" |
  "select-evidence" | "embed" | "save-answer" | "escalate" | "submit-trusted-answer" | "correct" | "settle";

const failures: Record<number, Fault> = {
  401: new Fault("UNAUTHENTICATED", 401), 403: new Fault("FORBIDDEN", 403),
  404: new Fault("NOT_FOUND", 404), 409: new Fault("CONFLICT", 409),
  413: new Fault("INVALID_REQUEST", 413), 415: new Fault("INVALID_REQUEST", 415),
  429: new Fault("RATE_LIMITED", 429, true), 503: new Fault("PROVIDER_UNAVAILABLE", 503, true),
};

export function httpBroker(origin: string, credential: string, fetcher: typeof fetch = fetch, allowLocal = false, transferOrigin?: string, enableD71 = false, enableD72 = false): Broker {
  const url = new URL(origin);
  const local = allowLocal && url.protocol === "http:" && url.hostname === "127.0.0.1";
  if ((!local && url.protocol !== "https:") || url.pathname !== "/" || url.username || url.password || url.search || url.hash)
    throw new Error("A fixed HTTPS broker origin is required");
  if (!scopedToken.safeParse(credential).success) throw new Error("A broker admission credential is required");
  const transfer = transferOrigin ? new URL(transferOrigin) : undefined;
  if (transfer && (transfer.protocol !== "https:" || transfer.pathname !== "/" ||
    transfer.username || transfer.password || transfer.search || transfer.hash || transfer.origin === url.origin))
    throw new Error("A distinct fixed HTTPS transfer origin is required");

  if (enableD72 && !transfer) throw new Error("D7.2 requires a fixed HTTPS transfer origin");

  async function post(route: "admit" | "document" | BrokerRoute, token: string, input: unknown, signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(25000);
    let response: Response;
    try {
      response = await fetcher(new URL(`/internal/knowledge/v1/${route}`, url), {
        method: "POST", redirect: "error",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(input), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      throw new Fault("PROCESSING_FAILED", 502, true);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw failures[response.status] ?? new Fault("PROCESSING_FAILED", 502, response.status >= 500);
    }
    return response;
  }

  async function json<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
    try {
      if (response.headers.get("content-type")?.split(";")[0] !== "application/json") throw new Error("Invalid broker media type");
      return schema.parse(JSON.parse((await collectBytes(response.body, 4 * 1024 * 1024)).toString("utf8")));
    } catch {
      await response.body?.cancel().catch(() => undefined);
      throw new Fault("PROCESSING_FAILED", 502);
    }
  }

  async function leasedDocument(response: Response, lease: Lease, signal: AbortSignal, requireLeased: boolean) {
    if (!transfer) {
      await response.body?.cancel();
      throw new Fault("PROCESSING_FAILED", 502);
    }
    let descriptor: z.infer<typeof transferDescriptor>;
    try {
      descriptor = (requireLeased ? d72Descriptor : transferDescriptor).parse(JSON.parse((await collectBytes(response.body, 4096)).toString("utf8")));
    } catch {
      throw new Fault("PROCESSING_FAILED", 502);
    }
    const remaining = Date.parse(descriptor.expiresAt) - Date.now();
    if (remaining <= 0 || remaining > 45000 || descriptor.leaseId !== lease.lease ||
      descriptor.workspaceId !== lease.workspaceId || descriptor.documentId !== lease.documentId ||
      descriptor.versionId !== lease.versionId || descriptor.jobId !== lease.jobId || descriptor.attempt !== lease.attempt)
      throw new Fault("CONFLICT", 409);
    // The broker provides a ticket and scoped identifiers. The configured service determines the destination.
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(Math.min(25000, remaining))]);
    const asset = await fetcher(new URL(`/v1/knowledge/documents/${lease.versionId}`, transfer), {
      method: "GET", redirect: "error", cache: "no-store", signal: deadline,
      headers: { Authorization: `Bearer ${descriptor.ticket}` },
    }).catch(() => {
      if (signal.aborted) throw signal.reason;
      throw new Fault("PROCESSING_FAILED", 502, true);
    });
    if (!asset.ok) {
      await asset.body?.cancel();
      throw failures[asset.status] ?? new Fault("PROCESSING_FAILED", 502, asset.status >= 500);
    }
    const mime = asset.headers.get("content-type")?.split(";")[0].toLowerCase();
    const length = asset.headers.get("content-length");
    if (mime !== descriptor.mime || (length !== null && length !== String(descriptor.size))) {
      await asset.body?.cancel();
      throw new InvalidDocument("invalid_document");
    }
    const bytes = await collectExactBytes(asset.body, descriptor.size).catch((error: unknown) => {
      if (error instanceof Fault) throw new InvalidDocument("invalid_document");
      throw error;
    });
    if (bytes.length !== descriptor.size || createHash("sha256").update(bytes).digest("hex") !== descriptor.sha256)
      throw new InvalidDocument("invalid_document");
    return { bytes, mime };
  }

  return {
    ownsDocumentBuffer: true,
    async admit(assertion, raw, operation, signal) {
      const requested: readonly BrokerCapability[] = operation === "ingest" && enableD72 ? documentCapabilities :
        !enableD71 ? [] : operation === "answer" ? brokerV2Operations : operation === "retrieve" ? ["retrieve-v2"] : [];
      const admission = await measured("broker", async () => json(await post("admit", credential, {
        assertion, requestBase64: raw.toString("base64"),
        ...(requested.length ? { capabilities: requested } : {}),
      }, signal), admissionSchema));
      if (admission.kind === "accepted" && admission.capabilities?.some((capability) => !requested.some((item) => item === capability)))
        throw new Fault("PROCESSING_FAILED", 502);
      if (admission.kind === "accepted" && admission.capabilities) {
        const grants = admission.capabilities;
        if (grants.includes("stage-publication") !== grants.includes("complete-staged") ||
          (grants.includes("stage-publication") && !grants.includes("leased-document")))
          throw new Fault("PROCESSING_FAILED", 502);
      }
      return admission;
    },
    async call(capability, route, input, schema, signal) {
      return measured("broker", async () => json(await post(route, capability, input, signal), schema));
    },
    async document(capability, lease, signal, requireLeased = false) {
      try { return await readDocument(capability, lease, signal, requireLeased); }
      catch (error) {
        if (error instanceof Fault && error.status === 413) throw new InvalidDocument("invalid_document");
        if (error instanceof Fault && error.status === 415) throw new InvalidDocument("unsupported_format");
        throw error;
      }
    },
  };

  async function readDocument(capability: string, lease: Lease, signal: AbortSignal, requireLeased: boolean) {
    const response = await post("document", capability, lease, signal);
    const mime = response.headers.get("content-type")?.split(";")[0].toLowerCase() ?? "";
    if (mime === transferType) return leasedDocument(response, lease, signal, requireLeased);
    if (requireLeased) {
      await response.body?.cancel();
      throw new Fault("PROCESSING_FAILED", 502);
    }
    const length = Number(response.headers.get("content-length"));
    if (length > documentLimit) {
      await response.body?.cancel();
      throw new InvalidDocument("invalid_document");
    }
    try {
      return { mime, bytes: await collectBytes(response.body, documentLimit) };
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof Fault) throw new InvalidDocument("invalid_document");
      throw error;
    }
  }
}

export class InvalidDocument extends Error {
  readonly code: z.infer<typeof processingError>;
  constructor(code: z.infer<typeof processingError>) {
    super(code);
    this.code = code;
  }
}

export function matchesLease(lease: Lease, request: KnowledgeRequest) {
  const expected = request.payload as { jobId: string; documentId: string; versionId: string; attempt: number };
  return lease.workspaceId === request.workspaceId && lease.jobId === expected.jobId &&
    lease.documentId === expected.documentId && lease.versionId === expected.versionId && lease.attempt === expected.attempt;
}
