import { z } from "zod";
import { citation } from "./contract.ts";
import { collectBytes, Fault, type KnowledgeRequest } from "./security.ts";

export const documentLimit = 20 * 1024 * 1024;
export const excerpt = citation.extend({ excerpt: z.string().trim().min(1).max(16000) });
export type Excerpt = z.infer<typeof excerpt>;
export const processingError = z.enum(["invalid_document", "unsupported_format", "provider_unavailable", "processing_failed"]);
export const status = z.enum(["queued", "processing", "succeeded", "failed"]);
export const vector = z.array(z.number().finite()).length(1536).refine((v) => v.some((n) => n !== 0));

const scopedToken = z.string().min(16).max(4096).regex(/^[A-Za-z0-9._~+/=-]+$/);
export const admissionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("accepted"), capability: scopedToken }),
  z.strictObject({ kind: z.literal("replayed"), response: z.unknown(), httpStatus: z.int().min(200).max(599) }),
]);

export const leaseSchema = z.strictObject({
  lease: scopedToken, workspaceId: z.uuid(), documentId: z.uuid(), versionId: z.uuid(),
  jobId: z.uuid(), attempt: z.int().min(1).max(3), heartbeatMs: z.int().min(1000).max(20000),
});

export type Admission = z.infer<typeof admissionSchema>;
export type Lease = z.infer<typeof leaseSchema>;
export type Broker = {
  admit(assertion: string, raw: Buffer): Promise<Admission>;
  call<T>(capability: string, route: BrokerRoute, input: unknown, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T>;
  document(capability: string, lease: Lease, signal: AbortSignal): Promise<{ mime: string; bytes: Buffer }>;
};

type BrokerRoute = "claim" | "heartbeat" | "complete" | "fail" | "status" | "retrieve" | "trusted-match" |
  "select-evidence" | "embed" | "save-answer" | "escalate" | "submit-trusted-answer" | "correct" | "settle";

const failures: Record<number, Fault> = {
  401: new Fault("UNAUTHENTICATED", 401), 403: new Fault("FORBIDDEN", 403),
  404: new Fault("NOT_FOUND", 404), 409: new Fault("CONFLICT", 409),
  429: new Fault("RATE_LIMITED", 429, true), 503: new Fault("PROVIDER_UNAVAILABLE", 503, true),
};

export function httpBroker(origin: string, credential: string, fetcher: typeof fetch = fetch, allowLocal = false): Broker {
  const url = new URL(origin);
  const local = allowLocal && url.protocol === "http:" && url.hostname === "127.0.0.1";
  if ((!local && url.protocol !== "https:") || url.pathname !== "/" || url.username || url.password || url.search || url.hash)
    throw new Error("A fixed HTTPS broker origin is required");
  if (!scopedToken.safeParse(credential).success) throw new Error("A broker admission credential is required");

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

  return {
    async admit(assertion, raw) {
      return json(await post("admit", credential, { assertion, requestBase64: raw.toString("base64") }), admissionSchema);
    },
    async call(capability, route, input, schema, signal) {
      return json(await post(route, capability, input, signal), schema);
    },
    async document(capability, lease, signal) {
      const response = await post("document", capability, lease, signal);
      const mime = response.headers.get("content-type")?.split(";")[0].toLowerCase() ?? "";
      try {
        return { mime, bytes: await collectBytes(response.body, documentLimit) };
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        if (error instanceof Fault) throw new InvalidDocument("invalid_document");
        throw error;
      }
    },
  };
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
