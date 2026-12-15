import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { parseKnowledgeRequest } from "../src/contract.ts";
import { ingest } from "../src/ingestion.ts";
import { canonicalPassages, chunkPublication, documentCapabilities, type DocumentLease } from "../src/document-transport.ts";
import { httpBroker, type Broker } from "../src/broker.ts";
import { Fault } from "../src/security.ts";

const lease: DocumentLease = { lease: randomUUID(), workspaceId: randomUUID(), jobId: randomUUID(), documentId: randomUUID(),
  versionId: randomUUID(), attempt: 1, heartbeatMs: 10000 };
const request = parseKnowledgeRequest({ version: "knowledge.v1", operation: "ingest", workspaceId: lease.workspaceId,
  requestId: randomUUID(), payload: { jobId: lease.jobId, documentId: lease.documentId, versionId: lease.versionId, attempt: 1 } });
const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const rows = ["Product Code,Note", ...Array.from({ length: 237 }, (_, index) => `AX-${index},Données contrôlées`)];
const source = Buffer.from(rows.join("\n"));

test("D7.2 canonical chunks bind UTF-8, field order and exact envelope byte limits", () => {
  const records = Array.from({ length: 240 }, (_, ordinal) => ({
    embedding: Array(1536).fill(0.000123456), body: "Équivalent — \"passage\"",
    pageNumber: null, ordinal,
  }));
  const chunks = chunkPublication(lease, records);
  assert.equal(chunks.length, 2);
  assert.deepEqual(chunks.flatMap(({ records }) => records.map(({ ordinal }) => ordinal)), records.map(({ ordinal }) => ordinal));
  for (const chunk of chunks) {
    assert.ok(Buffer.byteLength(JSON.stringify(chunk)) < 4_000_000);
    assert.match(canonicalPassages(chunk.records), /^\[\{"ordinal":\d+,"body":/u);
    assert.equal(chunk.sha256, digest(canonicalPassages(chunk.records)));
  }
});

test("D7.2 retries lost stage and completion acknowledgements with the identical lease-bound payloads", async () => {
  const delivered = new Map<number, string>();
  const completions: string[] = [];
  const calls: string[] = [];
  const fixture: Broker = {
    async admit() { throw new Error("Already admitted"); },
    async document(_capability, target, _signal, requireLeased) {
      assert.deepEqual(target, lease);
      assert.equal(requireLeased, true);
      return { mime: "text/csv", bytes: source };
    },
    async call(_capability, route, data, schema) {
      calls.push(route);
      if (route === "claim") return schema.parse(lease);
      if (route === "heartbeat") return schema.parse({ ok: true });
      if (route === "embed") return schema.parse({ model: "fixture", vectors: (data as { inputs: string[] }).inputs.map(() =>
        Array(1536).fill(0.000123456)) });
      if (route === "stage-publication") {
        const index = (data as { index: number }).index;
        const payload = JSON.stringify(data);
        if (index === 0 && !delivered.has(index)) {
          delivered.set(index, payload);
          throw new Fault("PROCESSING_FAILED", 502, true);
        }
        if (delivered.has(index)) assert.equal(delivered.get(index), payload);
        else delivered.set(index, payload);
        return schema.parse({ ok: true, index });
      }
      if (route === "complete-staged") {
        completions.push(JSON.stringify(data));
        assert.equal((data as { manifestSha256: string }).manifestSha256,
          digest(JSON.stringify([...delivered.values()].map((value) => JSON.parse(value).sha256))));
        assert.equal((data as { contentSha256: string }).contentSha256, digest(source));
        assert.equal((data as { passageCount: number }).passageCount, 238);
        if (completions.length === 1) throw new Fault("PROCESSING_FAILED", 502, true);
        return schema.parse({ jobId: lease.jobId, status: "succeeded" });
      }
      throw new Error(`Unexpected broker callback ${route}`);
    },
  };
  assert.deepEqual(await ingest(request, "opaque", fixture, documentCapabilities), { jobId: lease.jobId, status: "succeeded" });
  assert.equal(delivered.size, 2);
  assert.equal(completions.length, 2);
  assert.equal(completions[0], completions[1]);
  assert.ok(calls.indexOf("heartbeat") > calls.lastIndexOf("stage-publication"));
  assert.ok(!calls.includes("fail"));
});

test("D7.2 negotiation rejects orphaned staging grants and maps transfer errors safely", async () => {
  const origin = "https://broker.example.invalid";
  const transfer = "https://transfer.example.invalid";
  const auth = "fixture-admission-token";
  const mock: typeof fetch = async (_url, init) => {
    assert.deepEqual(JSON.parse(String(init?.body)).capabilities, documentCapabilities);
    return Response.json({ kind: "accepted", capability: auth, capabilities: ["stage-publication"] });
  };
  await assert.rejects(() => httpBroker(origin, auth, mock, false, transfer, false, true).admit("signed", Buffer.from("{}"), "ingest"),
    { message: "PROCESSING_FAILED" });
  for (const [status, code] of [[413, "invalid_document"], [415, "unsupported_format"]] as const) {
    const client = httpBroker(origin, auth, async () => new Response(null, { status }), false, transfer, false, true);
    await assert.rejects(client.document(auth, lease, new AbortController().signal, true), { message: code });
  }
  const downgraded = httpBroker(origin, auth, async () => new Response("legacy bytes", {
    headers: { "content-type": "text/plain" },
  }), false, transfer, false, true);
  await assert.rejects(downgraded.document(auth, lease, new AbortController().signal, true), { message: "PROCESSING_FAILED" });
});

test("an embedding failure after staging leaves the lease unpublished", async () => {
  const calls: string[] = [];
  const fixture: Broker = {
    async admit() { throw Error("Already admitted"); },
    async document() { return { mime: "text/csv", bytes: source }; },
    async call(_capability, route, data, schema) {
      calls.push(route);
      if (route === "claim") return schema.parse(lease);
      if (route === "heartbeat") return schema.parse({ ok: true });
      if (route === "embed") {
        const batch = data as { inputs: string[]; offset: number };
        if (batch.offset >= 224) throw new Fault("PROVIDER_UNAVAILABLE", 503, true);
        return schema.parse({ model: "fixture", vectors: batch.inputs.map(() => Array(1536).fill(0.000123456)) });
      }
      if (route === "stage-publication") return schema.parse({ ok: true, index: (data as { index: number }).index });
      if (route === "fail") {
        assert.equal((data as { errorCode: string }).errorCode, "provider_unavailable");
        return schema.parse({ jobId: lease.jobId, status: "queued" });
      }
      throw Error("Unexpected publication");
    },
  };
  assert.deepEqual(await ingest(request, "opaque", fixture, documentCapabilities), { jobId: lease.jobId, status: "queued" });
  assert.ok(calls.includes("stage-publication"));
  assert.ok(calls.lastIndexOf("embed") > calls.indexOf("stage-publication"));
  assert.ok(!calls.includes("complete") && !calls.includes("complete-staged"));
});
