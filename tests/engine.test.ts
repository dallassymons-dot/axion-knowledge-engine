import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { SignJWT } from "jose";
import type { z } from "zod";
import { knowledgeServer } from "../src/server.ts";
import { Fault, verifyAssertions } from "../src/security.ts";
import { httpBroker, type Broker, type Lease } from "../src/broker.ts";
import { extractDocument } from "../src/extraction.ts";
import { exactProductEvidence } from "../src/product-evidence.ts";
import { assess } from "../src/reasoning.ts";

const keys = generateKeyPairSync("ed25519");
const issuer = "axion-hub-test";
const workspaceId = randomUUID();
const otherWorkspace = randomUUID();
const actor = randomUUID();
const documentId = randomUUID();
const versionId = randomUUID();
const jobId = randomUUID();
const passageId = randomUUID();
const messageId = randomUUID();
const conversationId = randomUUID();
const source = { documentId, versionId, passageId, pageNumber: null, excerpt: "Use the service disconnect before maintenance." };

function request(operation: string, payload: object, fields = {}) {
  return { version: "knowledge.v1", workspaceId, requestId: randomUUID(), operation, payload, ...fields };
}

async function signed(body: ReturnType<typeof request>, claims = {}, kid = "test", lifetime = "1m") {
  const raw = JSON.stringify(body);
  const token = await new SignJWT({
    workspaceId: body.workspaceId, requestId: body.requestId, operation: body.operation,
    bodySha256: createHash("sha256").update(raw).digest("hex"), ...claims,
  }).setProtectedHeader({ alg: "EdDSA", kid }).setIssuer(issuer).setAudience("axion-knowledge-engine")
    .setSubject(actor).setIssuedAt().setExpirationTime(lifetime).setJti(randomUUID()).sign(keys.privateKey);
  return { raw, token };
}

function fixture() {
  const calls: string[] = [];
  const seen = new Set<string>();
  const accepted = new Map<string, { raw: string; cap: string; result?: { response: unknown; httpStatus: number } }>();
  let current: Lease | undefined;
  let lastAttempt = 0;
  let published: { body: string; embedding: number[]; ordinal: number }[] = [];
  let loseLease = false;
  let ambiguousCommit = false;
  let allowed = true;
  let trusted = false;
  let invalidDocument = false;
  let wrongScope = false;
  let errorCode: string | undefined;
  let jobState = "queued";
  let unavailable = false;
  let saved: unknown;
  let passages = [source];
  let proposed = [{ passageId: randomUUID(), quote: "Fake passage" }, { passageId, quote: "Made up" },
    { passageId, quote: source.excerpt }];
  const broker: Broker = {
    async admit(jwt, raw) {
      calls.push("admit");
      const body = JSON.parse(raw.toString());
      // Simulates the broker checking the signed transport, actor entitlement and scoped admission.
      if (!allowed || body.workspaceId !== workspaceId) throw new Fault("FORBIDDEN", 403);
      if (seen.has(jwt)) throw new Fault("CONFLICT", 409);
      seen.add(jwt);
      const prior = accepted.get(body.requestId);
      if (prior) {
        if (prior.raw !== raw.toString() || !prior.result) throw new Fault("CONFLICT", 409);
        return { kind: "replayed", ...prior.result };
      }
      const cap = randomUUID();
      accepted.set(body.requestId, { raw: raw.toString(), cap });
      return { kind: "accepted", capability: cap };
    },
    async call<T>(cap: string, route: Parameters<Broker["call"]>[1], raw: unknown, schema: z.ZodType<T>) {
      calls.push(route);
      const input = raw as { lease: Lease; jobId?: string; attempt?: number; errorCode?: string;
        passages?: typeof published; response?: unknown; httpStatus?: number };
      const entry = [...accepted.values()].find((entry) => entry.cap === cap);
      assert.ok(entry);
      if (["heartbeat", "embed", "complete", "fail"].includes(route) && (!current || current.lease !== input.lease.lease))
        throw new Fault("CONFLICT", 409);
      let result: unknown;
      switch (route) {
        case "claim":
          if (current || jobState === "succeeded" || input.attempt !== lastAttempt + 1 || input.jobId !== jobId)
            throw new Fault("CONFLICT", 409);
          lastAttempt++;
          current = { workspaceId, documentId, versionId: wrongScope ? randomUUID() : versionId,
            jobId, attempt: lastAttempt, lease: randomUUID(), heartbeatMs: 1000 };
          jobState = "processing";
          result = current;
          break;
        case "embed":
          assert.equal(published.length, 0);
          result = { model: "fixture-model", vectors: [Array(1536).fill(0.01)] };
          if (loseLease) current = undefined;
          break;
        case "complete":
          assert.equal(published.length, 0);
          published = input.passages!;
          current = undefined;
          jobState = "succeeded";
          if (ambiguousCommit) throw new Fault("PROCESSING_FAILED", 502, true);
          result = { jobId, status: jobState };
          break;
        case "fail":
          assert.equal(published.length, 0);
          errorCode = input.errorCode;
          current = undefined;
          jobState = lastAttempt === 3 || errorCode === "invalid_document" ? "failed" : "queued";
          result = { jobId, status: jobState };
          break;
        case "status":
          result = { jobId, status: jobState, ...(jobState === "failed" ? { errorCode } : {}) };
          break;
        case "heartbeat": result = { ok: true }; break;
        case "retrieve":
          if (unavailable) throw new Fault("PROVIDER_UNAVAILABLE", 503, true);
          result = { passages };
          break;
        case "trusted-match":
          result = trusted ? { trustedAnswerId: randomUUID(), answer: "Expert verified response", citations: [] } : null;
          break;
        case "select-evidence": result = proposed; break;
        case "save-answer": saved = raw; result = { messageId }; break;
        case "escalate": case "correct": result = { issueId: randomUUID(), status: "open" }; break;
        case "submit-trusted-answer": result = { answerId: randomUUID(), state: "verified" }; break;
        case "settle":
          entry.result = { response: input.response, httpStatus: input.httpStatus! };
          result = { ok: true };
          break;
      }
      return schema.parse(result);
    },
    async document(_cap, lease) {
      calls.push("document");
      assert.equal(lease.lease, current?.lease);
      assert.equal(lease.versionId, versionId);
      return { mime: "text/plain", bytes: Buffer.from(invalidDocument ? "\x00" : source.excerpt) };
    },
  };
  return {
    broker, calls, get saved() { return saved; }, get published() { return published; },
    disableProvider: () => { unavailable = true; },
    recall: (current: typeof passages, quotes: typeof proposed = []) => { passages = current; proposed = quotes; },
    revoke: () => { allowed = false; }, trust: () => { trusted = true; },
    loseLease: () => { loseLease = true; }, loseAcknowledgement: () => { ambiguousCommit = true; },
    mismatch: () => { wrongScope = true; }, malformedDocument: () => { invalidDocument = true; },
  };
}

async function withServer(run: (send: (body: ReturnType<typeof request>, signedRequest?: Awaited<ReturnType<typeof signed>>) =>
  Promise<{ status: number; body: { payload: Record<string, unknown> } }>, store: ReturnType<typeof fixture>) => Promise<void>) {
  const store = fixture();
  const server = knowledgeServer(verifyAssertions(issuer, { test: keys.publicKey.export({ type: "spki", format: "pem" }).toString() }), store.broker);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    await run(async (body, signedRequest) => {
      const { token } = signedRequest ?? await signed(body);
      const res = await fetch(`http://127.0.0.1:${address.port}/v1/knowledge`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    }, store);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

const query = () => request("retrieve", { domain: "technical", query: "maintenance", limit: 1 });
const ingestion = () => request("ingest", { documentId, versionId, jobId, attempt: 1 });

test("transport rejects tampering, unknown signing keys, request mismatch and cross-workspace access", () =>
  withServer(async (send, store) => {
    const body = query();
    assert.equal((await send({ ...body, payload: { ...body.payload, query: "changed" } }, await signed(body))).status, 401);
    assert.equal((await send(body, await signed(body, {}, "unrecognised"))).status, 401);
    assert.equal((await send(body, await signed(body, { workspaceId: otherWorkspace }))).status, 401);
    assert.equal((await send(body, await signed(body, {}, "test", "1s ago"))).status, 401);
    assert.equal((await send(body, await signed(body, {}, "test", "3m"))).status, 401);
    assert.deepEqual(store.calls, []);
    assert.equal((await send({ ...body, workspaceId: otherWorkspace })).status, 403);
    assert.equal((await send({ ...body, version: "knowledge.v2" })).status, 422);
    assert.equal((await send({ ...body, payload: { ...body.payload, domain: "unknown" } })).status, 400);
  }));

test("fresh identical deliveries are idempotent, consumed assertions and conflicting bytes are rejected", () =>
  withServer(async (send, store) => {
    const body = query();
    const assertion = await signed(body);
    const first = await send(body, assertion);
    assert.equal(first.status, 200);
    assert.equal((await send(body, assertion)).status, 409);
    assert.deepEqual(await send(body), first);
    assert.equal((await send({ ...body, payload: { ...body.payload, query: "changed" } })).status, 409);
    assert.equal(store.calls.filter((call) => call === "retrieve").length, 1);
    store.revoke();
    assert.equal((await send(body)).status, 403);
  }));

test("ingestion publishes passages and embeddings together and reports broker state", () =>
  withServer(async (send, store) => {
    const body = ingestion();
    const result = await send(body);
    assert.deepEqual(result.body.payload, { jobId, status: "succeeded" });
    assert.equal(store.published[0].body, source.excerpt);
    assert.equal(store.published[0].embedding.length, 1536);
    assert.deepEqual(await send(body), result);
    assert.equal(store.calls.filter((call) => call === "complete").length, 1);
    assert.deepEqual((await send(request("processing_status", { jobId }))).body.payload, { jobId, status: "succeeded" });
  }));

test("wrong document scope and stale lease cannot publish or mark failure", async () => {
  await withServer(async (send, store) => {
    store.mismatch();
    assert.equal((await send(ingestion())).status, 409);
    assert.ok(!store.calls.includes("document"));
  });
  await withServer(async (send, store) => {
    store.loseLease();
    assert.equal((await send(ingestion())).status, 409);
    assert.deepEqual(store.published, []);
    assert.ok(!store.calls.includes("fail"));
  });
});

test("an ambiguous publication never becomes a failure and invalid uploads publish nothing", async () => {
  await withServer(async (send, store) => {
    store.loseAcknowledgement();
    assert.equal((await send(ingestion())).status, 502);
    assert.deepEqual((await send(request("processing_status", { jobId }))).body.payload, { jobId, status: "succeeded" });
    assert.ok(!store.calls.includes("fail"));
  });
  await withServer(async (send, store) => {
    store.malformedDocument();
    assert.deepEqual((await send(ingestion())).body.payload, { jobId, status: "failed" });
    assert.deepEqual((await send(request("processing_status", { jobId }))).body.payload, { jobId, status: "failed", errorCode: "invalid_document" });
    assert.deepEqual(store.published, []);
  });
});

test("answers reuse trusted knowledge and filter invented model evidence before persistence", () =>
  withServer(async (send, store) => {
    const body = () => request("answer", { domain: "technical", question: "What is the maintenance procedure?", conversationId });
    assert.deepEqual((await send(body())).body.payload, {
      messageId, state: "source_backed", answer: source.excerpt, citations: [{ passageId, documentId, versionId, pageNumber: null }],
    });
    assert.ok(store.saved);
    store.trust();
    assert.deepEqual((await send(body())).body.payload, { messageId, state: "verified", answer: "Expert verified response", citations: [] });
    assert.equal((await send(request("escalate", { messageId, categoryId: randomUUID(), reason: "Check evidence" }))).status, 200);
    assert.equal((await send(request("correct", { messageId, correction: "Check maintenance instructions" }))).status, 200);
    assert.equal((await send(request("submit_trusted_answer", {
      categoryId: randomUUID(), question: "When?", answer: "After inspection",
    }))).status, 200);
  }));

test("broker streams one version through a fixed HTTPS callback and refuses redirects", async () => {
  const lease = { workspaceId, documentId, versionId, jobId, attempt: 1, lease: randomUUID(), heartbeatMs: 1000 };
  const fixtureFetch: typeof fetch = async (url, options) => {
    assert.equal(String(url), "https://hub.example/internal/knowledge/v1/document");
    assert.equal(options?.redirect, "error");
    assert.deepEqual(JSON.parse(String(options?.body)), lease);
    return new Response(source.excerpt, { headers: { "Content-Type": "text/plain" } });
  };
  const transport = httpBroker("https://hub.example", randomUUID(), fixtureFetch);
  assert.equal((await transport.document(randomUUID(), lease, new AbortController().signal)).bytes.toString(), source.excerpt);
  assert.throws(() => httpBroker("http://hub.example", randomUUID(), fixtureFetch));
});

test("extraction rejects spoofed media and accepts bounded Markdown", async () => {
  const signal = new AbortController().signal;
  assert.equal((await extractDocument(Buffer.from("# Maintenance"), "text/markdown", signal))[0].body, "# Maintenance");
  await assert.rejects(extractDocument(Buffer.from("fake PDF"), "application/pdf", signal), { message: "invalid_document" });
  await assert.rejects(extractDocument(Buffer.from("fake Word"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document", signal), { message: "invalid_document" });
});

test("extracts actual PDF page text and DOCX document text", async () => {
  const signal = new AbortController().signal;
  const pdf = await readFile(new URL("./fixtures/procedure.pdf", import.meta.url));
  const word = await readFile(new URL("./fixtures/procedure.docx", import.meta.url));
  assert.deepEqual(await extractDocument(pdf, "application/pdf", signal),
    [{ body: "Disconnect power before service.", pageNumber: 1 }]);
  assert.deepEqual(await extractDocument(word, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", signal),
    [{ body: "Disconnect power before service.", pageNumber: null }]);
});

test("CSV and Excel keep product identifiers, prices, headers and source rows", async () => {
  const signal = new AbortController().signal;
  const csv = await extractDocument(Buffer.from('Product Code,Price,Note\r\nAX-0042,87.50,"Parts, included"'),"text/csv",signal);
  assert.equal(csv[1].body,"Sheet CSV · Row 2 · Product Code: AX-0042 | Price: 87.50 | Note: Parts, included");
  const input = await readFile(new URL("./fixtures/distribution.xlsx",import.meta.url));
  const xlsx = await extractDocument(input,"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",signal);
  assert.equal(xlsx[1].body,"Sheet Price List · Row 7 · Product Code: AX-0042 | Price: 87.50");
  await assert.rejects(extractDocument(Buffer.from('Code,Price\n"AX-0042,87.50'),"text/csv",signal),{message:"invalid_document"});
});

const ask = (question: string) => request("answer", { domain: "technical", conversationId, question });

test("provider outages return a retryable error without saving an unsupported answer", () =>
  withServer(async (send, store) => {
    store.disableProvider();
    const response = await send(ask("What pressure is AX-0042 rated for?"));
    assert.equal(response.status, 503);
    assert.deepEqual(response.body.payload, { code: "PROVIDER_UNAVAILABLE", retryable: true });
    assert.ok(!store.calls.includes("save-answer"));
  }));

test("returns the exact price with its citation and reports contradictory prices for that SKU", () => withServer(async (send, store) => {
  const csv = await readFile(new URL("./fixtures/alder-price-list.csv", import.meta.url));
  const rows = (await extractDocument(csv, "text/csv", new AbortController().signal)).slice(1).map((row) =>
    ({ ...source, passageId: randomUUID(), excerpt: row.body }));
  const [ax42, ax420, conflicting] = rows;
  const question = "How much is AX-0042?";
  assert.deepEqual(exactProductEvidence(question, rows), [ax42, conflicting]);
  assert.equal(assess(question, [ax42, { ...ax42, excerpt: ax42.excerpt.replace("87.50", "87.500") }]).state, "source_backed");
  store.recall([ax420, ax42]);
  const answer = await send(ask(question));
  assert.equal(answer.body.payload.state, "source_backed");
  assert.equal(answer.body.payload.answer, ax42.excerpt);
  assert.deepEqual(answer.body.payload.citations, [{ documentId, versionId, pageNumber: null, passageId: ax42.passageId }]);
  assert.ok(!store.calls.includes("select-evidence"));

  store.recall([ax420, ax42, conflicting]);
  const conflict = await send(ask(question));
  assert.equal(conflict.body.payload.state, "conflicting_information");
  assert.equal(conflict.body.payload.answer, `${ax42.excerpt}\n\n${conflicting.excerpt}`);
}));

test("rejects partial numbers and near-miss SKUs in proposed evidence, then routes an explicit review", () =>
  withServer(async (send, store) => {
    const manual = { ...source, excerpt: "Model AX-00420 has a 142.5 mm inlet." };
    const sheet = { ...source, passageId: randomUUID(), excerpt: "Model AX-0042 has a 114.5 mm inlet." };
    store.recall([manual, sheet], [{ passageId: manual.passageId, quote: manual.excerpt },
      { passageId: sheet.passageId, quote: "14.5 mm inlet." }]);
    const answer = await send(ask("What inlet diameter does AX-0042 have?"));
    assert.equal(answer.body.payload.state, "unable_to_verify");
    assert.deepEqual(answer.body.payload.citations, []);
    const categoryId = randomUUID();
    const escalation = await send(request("escalate", { categoryId, messageId, reason: "Confirm inlet diameter." }));
    assert.equal(escalation.body.payload.status, "open");
    const expert = await send(request("submit_trusted_answer", {
      categoryId, question: "What inlet diameter does AX-0042 have?", answer: "114.5 mm",
    }));
    assert.equal(expert.body.payload.state, "verified");
    assert.ok(store.calls.includes("submit-trusted-answer"));
  }));

test("preserves Markdown structure and cites the manual and catalogue independently", () =>
  withServer(async (send, store) => {
    const signal = new AbortController().signal;
    const manual = await readFile(new URL("./fixtures/alder-ax-manual.md", import.meta.url));
    const catalogue = await readFile(new URL("./fixtures/alder-price-list.csv", import.meta.url));
    const [instructions] = await extractDocument(manual, "text/markdown", signal);
    assert.match(instructions.body, /## Compatibility\n\| Product Code \| Compatible accessory \|/);
    const [, priceRow] = await extractDocument(catalogue, "text/csv", signal);
    const pricing = { ...source, documentId: randomUUID(), versionId: randomUUID(),
      passageId: randomUUID(), excerpt: priceRow.body };
    const installation = { ...source, excerpt: instructions.body };
    store.recall([installation, pricing], [
      { passageId, quote: "AX-0042 requires a 114.5 mm inlet." },
      { passageId: pricing.passageId, quote: pricing.excerpt },
    ]);
    const answer = await send(ask("What inlet and list price does AX-0042 have?"));
    assert.equal(answer.body.payload.state, "source_backed");
    assert.deepEqual((answer.body.payload.citations as { documentId: string }[]).map((cite) => cite.documentId),
      [documentId, pricing.documentId]);
  }));
