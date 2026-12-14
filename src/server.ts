import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { z } from "zod";
import { knowledgeVersion, parseKnowledgeRequest, parseKnowledgeResponse } from "./contract.ts";
import { collectBytes, Fault, type KnowledgeRequest, type VerifyAssertion } from "./security.ts";
import type { Broker } from "./broker.ts";
import { hybridAnswerLimit, runKnowledge } from "./knowledge.ts";

const envelope = z.object({
  version: z.string(), workspaceId: z.uuid(), requestId: z.uuid(),
  operation: z.enum(["ingest", "processing_status", "retrieve", "answer", "escalate", "submit_trusted_answer", "correct"]),
});
const brokerAck = z.strictObject({ ok: z.literal(true) });

export function knowledgeServer(verify: VerifyAssertion, broker: Broker,
  { maxActive = 8, answerLimit = hybridAnswerLimit }: { maxActive?: number; answerLimit?: number } = {}) {
  if (!Number.isInteger(maxActive) || maxActive < 1) throw new Error("Invalid concurrency limit");
  if (!Number.isInteger(answerLimit) || answerLimit < 1 || answerLimit > 20) throw new Error("Invalid hybrid answer candidate limit");
  let active = 0;
  return createServer({ requestTimeout: 15000, headersTimeout: 10000, maxHeaderSize: 16384 }, async (req, res) => {
    if (req.method === "GET" && req.url === "/healthz") { send(res, 200, { service: "axion-knowledge-engine", contract: knowledgeVersion }); return; }
    if (req.url !== "/v1/knowledge") { send(res, 404, { code: "NOT_FOUND", retryable: false }); return; }
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      send(res, 405, { code: "INVALID_REQUEST", retryable: false });
      return;
    }
    if (active >= maxActive) { send(res, 429, { code: "RATE_LIMITED", retryable: true }); return; }
    active++;
    try {
      await respond(req, res, verify, broker, answerLimit);
    } finally {
      active--;
    }
  });
}

async function respond(req: IncomingMessage, res: ServerResponse, verify: VerifyAssertion, broker: Broker, answerLimit: number) {
  let routing: z.infer<typeof envelope> | undefined;
  let request: KnowledgeRequest | undefined;
  let capability: string | undefined;
  try {
    if (req.headers["content-type"]?.split(";")[0] !== "application/json" || req.headers["content-encoding"])
      throw new Fault("INVALID_REQUEST", 400);
    const token = /^Bearer ([^ ]+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (!token) throw new Fault("UNAUTHENTICATED", 401);
    const raw = await collectBytes(req, 96 * 1024);
    let parsed: unknown;
    try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); }
    catch { throw new Fault("INVALID_REQUEST", 400); }
    routing = envelope.safeParse(parsed).data;
    const claims = await verify(token, raw);
    if (!routing) throw new Fault("INVALID_REQUEST", 400);
    if (claims.workspaceId !== routing.workspaceId || claims.requestId !== routing.requestId || claims.operation !== routing.operation)
      throw new Fault("UNAUTHENTICATED", 401);
    if (routing.version !== knowledgeVersion) throw new Fault("UNSUPPORTED_VERSION", 422);
    request = parseKnowledgeRequest(parsed);

    // Admission validates the actor against the Hub and atomically consumes jti across engine replicas.
    const admission = await broker.admit(token, raw, request.operation);
    if (admission.kind === "replayed") {
      validateResponse(admission.response, request, admission.httpStatus);
      send(res, admission.httpStatus, admission.response);
      return;
    }
    capability = admission.capability;
    const payload = await runKnowledge(request, capability, broker, admission.capabilities, answerLimit);
    const response = { ...routing, outcome: "ok", payload };
    validateResponse(response, request, 200);
    await broker.call(capability, "settle", { httpStatus: 200, response }, brokerAck);
    send(res, 200, response);
  } catch (error) {
    const fault = error instanceof Fault ? error : error instanceof z.ZodError && !request
      ? new Fault("INVALID_REQUEST", 400) : new Fault("PROCESSING_FAILED", 502, true);
    const payload = { code: fault.code, retryable: fault.retryable };
    // There is no v1 envelope to echo when routing is missing or the client uses another version.
    const response = routing?.version === knowledgeVersion ? { ...routing, outcome: "error", payload } : payload;
    if (capability && fault.status !== 502) {
      try { await broker.call(capability, "settle", { httpStatus: fault.status, response }, brokerAck); }
      catch { send(res, 502, { ...routing, outcome: "error", payload: { code: "PROCESSING_FAILED", retryable: true } }); return; }
    }
    send(res, fault.status, response);
  }
}

function validateResponse(value: unknown, request: KnowledgeRequest, status: number) {
  try {
    const response = parseKnowledgeResponse(value, request);
    if ((response.outcome === "ok") !== (status === 200)) throw new Error("Invalid response status");
  } catch {
    throw new Fault("PROCESSING_FAILED", 502);
  }
}

function send(res: ServerResponse, status: number, payload: unknown) {
  if (res.destroyed) return;
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(payload));
}
