import { performance } from "node:perf_hooks";
import { traces, type Trace } from "./operations.ts";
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

type Options = {
  maxActive?: number; maxIngress?: number; maxIngestion?: number; maxWorkspace?: number;
  answerLimit?: number; metrics?: (entry: Record<string, unknown>) => void;
};

export function knowledgeServer(verify: VerifyAssertion, broker: Broker, options: Options = {}) {
  const { maxActive = 8, maxIngress = maxActive * 2, maxIngestion = Math.min(2, maxActive),
    maxWorkspace = Math.min(4, maxActive), answerLimit = hybridAnswerLimit, metrics } = options;
  if ([maxActive, maxIngress, maxIngestion, maxWorkspace].some((limit) => !Number.isInteger(limit) || limit < 1 || limit > 128) ||
    maxIngress < maxActive || maxIngestion > maxActive || maxWorkspace > maxActive) throw new Error("Invalid concurrency limits");
  if (!Number.isInteger(answerLimit) || answerLimit < 1 || answerLimit > 20) throw new Error("Invalid hybrid answer candidate limit");
  let ingress = 0, active = 0, ingestions = 0;
  let draining = false;
  const workspaces = new Map<string, { active: number; ingestions: number }>();
  const forced = new AbortController();
  const responses = new Set<ServerResponse>();
  let completeDrain = () => {};

  function reserve(request: KnowledgeRequest, trace?: Trace) {
    if (draining) {
      if (trace) trace.admission = "draining";
      throw new Fault("PROVIDER_UNAVAILABLE", 503, true);
    }
    const ingestion = request.operation === "ingest";
    const workspace = workspaces.get(request.workspaceId) ?? { active: 0, ingestions: 0 };
    const reason = active >= maxActive ? "overload" :
      workspace.active >= maxWorkspace ? "workspace_limit" :
      ingestion && (ingestions >= maxIngestion || workspace.ingestions >= 1) ? "ingestion_limit" : undefined;
    if (reason) {
      if (trace) trace.admission = reason;
      throw new Fault("RATE_LIMITED", 429, true);
    }
    active++;
    workspace.active++;
    if (ingestion) { ingestions++; workspace.ingestions++; }
    workspaces.set(request.workspaceId, workspace);
    return () => {
      active--;
      workspace.active--;
      if (ingestion) { ingestions--; workspace.ingestions--; }
      if (!workspace.active) workspaces.delete(request.workspaceId);
    };
  }

  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000, connectionsCheckingInterval: 1000, maxHeaderSize: 16384 }, async (req, res) => {
    if (req.method === "GET" && req.url === "/healthz") { send(res, 200, { service: "axion-knowledge-engine", contract: knowledgeVersion }); return; }
    if (req.method === "GET" && req.url === "/readyz") { send(res, draining ? 503 : 200, { ready: !draining }); return; }
    if (req.url !== "/v1/knowledge") { send(res, 404, { code: "NOT_FOUND", retryable: false }); return; }
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      send(res, 405, { code: "INVALID_REQUEST", retryable: false });
      return;
    }
    const trace: Trace | undefined = metrics ? { phases: {} } : undefined;
    const start = trace ? performance.now() : 0;
    const report = () => {
      if (!trace) return;
      try {
        metrics?.({ event: "knowledge_request", ...trace, status: res.statusCode,
          durationMs: Math.round((performance.now() - start) * 100) / 100, active, activeIngestion: ingestions,
          ingress, completed: res.writableFinished, queued: 0, rssBytes: process.memoryUsage.rss() });
      } catch { /* Metrics delivery is optional and must not affect answers. */ }
    };
    if (draining || ingress >= maxIngress) {
      if (trace) trace.admission = draining ? "draining" : "overload";
      res.setHeader("Connection", "close");
      res.setHeader("Retry-After", "1");
      send(res, draining ? 503 : 429, { code: draining ? "PROVIDER_UNAVAILABLE" : "RATE_LIMITED", retryable: true });
      report();
      return;
    }
    ingress++;
    responses.add(res);
    const handle = () => respond(req, res, verify, broker, answerLimit, forced.signal, (request) => reserve(request, trace), trace);
    try { await (trace ? traces.run(trace, handle) : handle()); }
    finally { ingress--; responses.delete(res); report(); completeDrain(); }
  });

  let shuttingDown: Promise<void> | undefined;
  const drain = (timeoutMs = 25000) => {
    if (shuttingDown) return shuttingDown;
    draining = true;
    for (const response of responses) response.shouldKeepAlive = false;
    shuttingDown = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        forced.abort(new Fault("PROCESSING_FAILED", 502, true));
        server.closeAllConnections();
      }, timeoutMs);
      timer.unref();
      let closed = false;
      completeDrain = () => {
        if (!closed || ingress) return;
        clearTimeout(timer);
        resolve();
      };
      server.close(() => { closed = true; completeDrain(); });
    });
    return shuttingDown;
  };
  return Object.assign(server, { drain });
}

async function respond(req: IncomingMessage, res: ServerResponse, verify: VerifyAssertion, broker: Broker, answerLimit: number,
  forced: AbortSignal, reserve: (request: KnowledgeRequest) => () => void, trace?: Trace) {
  let routing: z.infer<typeof envelope> | undefined;
  let request: KnowledgeRequest | undefined;
  let capability: string | undefined;
  let release: (() => void) | undefined;
  let signal = forced;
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

    // Reserve from the verified assertion before consuming an admission nonce.
    if (trace) { trace.operation = request.operation; trace.requestId = request.requestId; }
    release = reserve(request);
    signal = AbortSignal.any([forced, AbortSignal.timeout(request.operation === "ingest" ? 192000 : 60000)]);
    const admission = await broker.admit(token, raw, request.operation, signal);
    if (admission.kind === "replayed") {
      validateResponse(admission.response, request, admission.httpStatus);
      if (trace) trace.result = "replayed";
      send(res, admission.httpStatus, admission.response);
      return;
    }
    capability = admission.capability;
    const payload = await runKnowledge(request, capability, broker, admission.capabilities, answerLimit, signal);
    const response = { ...routing, outcome: "ok", payload };
    if (trace) {
      const result = payload as { state?: string; status?: string };
      trace.result = result.state ?? result.status ?? "ok";
    }
    validateResponse(response, request, 200);
    await broker.call(capability, "settle", { httpStatus: 200, response }, brokerAck, signal);
    send(res, 200, response);
  } catch (error) {
    const fault = error instanceof Fault ? error : error instanceof z.ZodError && !request
      ? new Fault("INVALID_REQUEST", 400) : new Fault("PROCESSING_FAILED", 502, true);
    if (!capability && (fault.status === 429 || fault.status === 503)) res.setHeader("Retry-After", "1");
    if (trace) trace.result = fault.code;
    const payload = { code: fault.code, retryable: fault.retryable };
    // There is no v1 envelope to echo when routing is missing or the client uses another version.
    const response = routing?.version === knowledgeVersion ? { ...routing, outcome: "error", payload } : payload;
    if (capability && !signal.aborted && fault.status !== 502) {
      try { await broker.call(capability, "settle", { httpStatus: fault.status, response }, brokerAck, signal); }
      catch { send(res, 502, { ...routing, outcome: "error", payload: { code: "PROCESSING_FAILED", retryable: true } }); return; }
    }
    send(res, fault.status, response);
  } finally { release?.(); }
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
