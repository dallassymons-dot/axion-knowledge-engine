import assert from "node:assert/strict";
import { generateKeyPairSync, createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { SignJWT } from "jose";
import { knowledgeServer } from "../src/server.ts";
import { verifyAssertions } from "../src/security.ts";
import type { Broker } from "../src/broker.ts";
import { assess } from "../src/reasoning.ts";

const keys = generateKeyPairSync("ed25519");
const verify = verifyAssertions("test-hub", { local: keys.publicKey.export({ format: "pem", type: "spki" }).toString() });
const sampleQuestion = "What is the voltage of ZB-95?";
const workspaceA = randomUUID(), workspaceB = randomUUID();
function deferred() { return Promise.withResolvers<void>(); }

async function signed(workspaceId: string, operation: "processing_status" | "ingest" = "processing_status") {
  const requestId = randomUUID(), jobId = randomUUID();
  const payload = operation === "processing_status" ? { jobId } : { jobId, documentId: randomUUID(), versionId: randomUUID(), attempt: 1 };
  const body = JSON.stringify({ version: "knowledge.v1", workspaceId, requestId, operation, payload });
  const token = await new SignJWT({ workspaceId, requestId, operation, bodySha256: createHash("sha256").update(body).digest("hex") })
    .setProtectedHeader({ alg: "EdDSA", kid: "local" }).setIssuer("test-hub").setAudience("axion-knowledge-engine")
    .setSubject("fixture-private-actor").setIssuedAt().setExpirationTime("2m").setJti(randomUUID()).sign(keys.privateKey);
  return { method: "POST", body, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
}

function fixture(run: (route: string, signal?: AbortSignal) => Promise<void> = async () => {}) {
  let admissions = 0;
  const broker: Broker = {
    async admit() { admissions++; return { kind: "accepted", capability: "fixture-private-token" }; },
    async call(_token, route, input, schema, signal) {
      await run(route, signal);
      if (route === "status") return schema.parse({ jobId: (input as { jobId: string }).jobId, status: "succeeded" });
      if (route === "settle") return schema.parse({ ok: true });
      throw Error("fixture internal details");
    },
    async document() { throw Error("Unreachable"); },
  };
  return { broker, admissions: () => admissions };
}
async function listen(server: ReturnType<typeof knowledgeServer>) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

test("a signed workspace cannot occupy another workspace's reserved capacity or consume its own retry nonce", async () => {
  const entered = deferred(), finish = deferred();
  let shouldWait = true;
  const mock = fixture(async (route) => {
    if (route === "status" && shouldWait) { shouldWait = false; entered.resolve(); await finish.promise; }
  });
  const logs: unknown[] = [];
  const server = knowledgeServer(verify, mock.broker, { maxActive: 3, maxWorkspace: 1, metrics: (entry) => logs.push(entry) });
  const url = await listen(server);
  const first = fetch(url + "/v1/knowledge", await signed(workspaceA));
  try {
    await entered.promise;
    const retry = await signed(workspaceA);
    const limited = await fetch(url + "/v1/knowledge", retry);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "1");
    assert.equal((await limited.json()).payload.code, "RATE_LIMITED");
    assert.equal(mock.admissions(), 1);
    assert.equal((await fetch(url + "/v1/knowledge", await signed(workspaceB))).status, 200);
    finish.resolve();
    assert.equal((await first).status, 200);
    assert.equal((await fetch(url + "/v1/knowledge", retry)).status, 200);
    const recorded = JSON.stringify(logs);
    assert.match(recorded, /workspace_limit/u);
    assert.doesNotMatch(recorded, /fixture-private|workspaceId|authorization|fixture internal details/u);
  } finally { finish.resolve(); await server.drain(1000); }
});

test("global ingestion cap reserves interactive work under concurrent tenants", async () => {
  const entered = deferred(), done = deferred();
  const mock = fixture(async (route) => {
    if (route === "claim") { entered.resolve(); await done.promise; }
  });
  const server = knowledgeServer(verify, mock.broker, { maxActive: 3, maxIngestion: 1 });
  const url = await listen(server);
  const first = fetch(url + "/v1/knowledge", await signed(workspaceA, "ingest"));
  try {
    await entered.promise;
    assert.equal((await fetch(url + "/v1/knowledge", await signed(workspaceB, "ingest"))).status, 429);
    assert.equal((await fetch(url + "/v1/knowledge", await signed(workspaceB))).status, 200);
    done.resolve();
    assert.equal((await first).status, 502);
  } finally { done.resolve(); await server.drain(1000); }
});

test("graceful drain lets an admitted request settle and force deadline cancels stuck work", async () => {
  for (const expires of [false, true]) {
    const entered = deferred(), giveReply = deferred(), cancelled = deferred();
    const mock = fixture(async (route, signal) => {
      if (route !== "status") return;
      entered.resolve();
      signal?.addEventListener("abort", () => { cancelled.resolve(); giveReply.reject(signal.reason); }, { once: true });
      await giveReply.promise;
    });
    const server = knowledgeServer(verify, mock.broker);
    const url = await listen(server);
    const response = fetch(url + "/v1/knowledge", await signed(workspaceA)).then((value) => value.status, () => "closed");
    await entered.promise;
    const draining = server.drain(expires ? 40 : 3000);
    if (expires) await cancelled.promise;
    else giveReply.resolve();
    assert.equal(await response, expires ? "closed" : 200);
    await draining;
  }
});

test("deduplicated parsing retains separate citations across requests and across identical source rows", () => {
  const source = () => ({ passageId: randomUUID(), documentId: randomUUID(), versionId: randomUUID(), pageNumber: 1,
    excerpt: "Model: ZB-95 | Voltage: 230 V" });
  const first = source(), second = source();
  const [left] = assess(sampleQuestion, [first]).quotes;
  const [right] = assess(sampleQuestion, [second]).quotes;
  assert.equal(left.passageId, first.passageId);
  assert.equal(right.passageId, second.passageId);
  assert.deepEqual(assess(sampleQuestion, [first, second]).candidates.map(({ passageId }) => passageId),
    [first.passageId, second.passageId]);
});

test("worker ownership transfer is opt-in and preserves the existing caller buffer contract", async () => {
  const { extractDocument } = await import("../src/extraction.ts");
  const text = "Model: ZB-95 | Voltage: 230 V";
  const shared = Buffer.from(text);
  assert.equal((await extractDocument(shared, "text/plain", AbortSignal.timeout(30000)))[0].body, text);
  assert.equal(shared.toString(), text);
  const owned = Buffer.allocUnsafeSlow(Buffer.byteLength(text));
  owned.write(text);
  assert.equal((await extractDocument(owned, "text/plain", AbortSignal.timeout(30000), true))[0].body, text);
  assert.equal(owned.byteLength, 0);
});

test("the process-wide worker limit rejects overflow and reopens after all workers release", async () => {
  const { extractDocument } = await import("../src/extraction.ts");
  const bytes = Buffer.from("A bounded fictional technical document.");
  const results = await Promise.allSettled(Array.from({ length: 5 }, () =>
    extractDocument(bytes, "text/plain", AbortSignal.timeout(30000))));
  assert.equal(results.filter(({ status }) => status === "fulfilled").length, 4);
  assert.ok(results[4].status === "rejected");
  assert.equal(results[4].reason.code, "RATE_LIMITED");
  assert.equal((await extractDocument(bytes, "text/plain", AbortSignal.timeout(30000))).length, 1);
});

test("an in-flight Tesseract operation rejects on abort after the child closes", {
  skip: process.env.AXION_TEST_OCR !== "true",
}, async () => {
  const { readFile } = await import("node:fs/promises");
  const { observeImage } = await import("../src/multimodal/ocr.ts");
  const bytes = await readFile(new URL("../eval/fixtures/k5/plate.png", import.meta.url));
  const controller = new AbortController();
  const input = { pageNumber: null, type: "product_image" } as const;
  const processing = observeImage(bytes, "image/png", input, controller.signal);
  setImmediate(() => controller.abort(new Error("fixture OCR cancellation")));
  await assert.rejects(processing, /fixture OCR cancellation/u);
  const subsequent = await observeImage(bytes, "image/png", input, AbortSignal.timeout(8000));
  assert.equal(subsequent.status, "observed");
});
