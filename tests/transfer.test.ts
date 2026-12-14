import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { httpBroker, type Lease } from "../src/broker.ts";

const challenge: Lease = {
  lease: randomUUID(), workspaceId: randomUUID(), documentId: randomUUID(), versionId: randomUUID(), jobId: randomUUID(),
  attempt: 2, heartbeatMs: 10000,
};
const bytes = Buffer.from("AX420 | Pressure: 2 bar");
const capability = "request-capability-not-for-forwarding";
const ticket = "gateway-ticket-limited-to-one-version";
const gateway = "https://documents.example.invalid";
const broker = "https://broker.example.invalid";
const credential = "engine-admission-test-credential";
function descriptor() {
  const { lease, workspaceId, documentId, versionId, jobId, attempt } = challenge;
  return { workspaceId, documentId, versionId, jobId, attempt, leaseId: lease, ticket,
    expiresAt: new Date(Date.now() + 30000).toISOString(), size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"), mime: "text/plain" };
}

function fixture(overrides: Record<string, unknown> = {}, stream = () => new Response(bytes, {
  headers: { "content-type": "text/plain" },
})) {
  const calls: { url: string; method?: string; auth: string | null; redirect?: RequestRedirect }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, method: init?.method, auth: new Headers(init?.headers).get("authorization"), redirect: init?.redirect });
    if (url === `${broker}/internal/knowledge/v1/document`) {
      return Response.json({ ...descriptor(), ...overrides }, {
        headers: { "content-type": "application/vnd.axion.leased-document+json" },
      });
    }
    assert.equal(url, `${gateway}/v1/knowledge/documents/${challenge.versionId}`);
    return stream();
  };
  return { fetcher, calls, getDocument: () => httpBroker(broker, credential, fetcher, false, gateway)
    .document(capability, challenge, new AbortController().signal) };
}

test("leased transfer uses its fixed HTTPS origin and forwards only the narrow transfer ticket", async () => {
  const mock = fixture();
  assert.deepEqual(await mock.getDocument(), { bytes, mime: "text/plain" });
  assert.deepEqual(mock.calls, [
    { url: `${broker}/internal/knowledge/v1/document`, method: "POST", auth: `Bearer ${capability}`, redirect: "error" },
    { url: `${gateway}/v1/knowledge/documents/${challenge.versionId}`, method: "GET", auth: `Bearer ${ticket}`, redirect: "error" },
  ]);
  for (const invalid of ["http://127.0.0.1", `${gateway}/untrusted`, `${gateway}?redirect=anything`, broker]) {
    assert.throws(() => httpBroker(broker, credential, mock.fetcher, false, invalid), /distinct fixed HTTPS/);
  }
});
test("unconfigured, mismatched, expired, or URL-bearing transfer descriptors initiate no asset fetch", async () => {
  const signal = new AbortController().signal;
  const disabled = fixture();
  await assert.rejects(httpBroker(broker, credential, disabled.fetcher).document(capability, challenge, signal), { message: "PROCESSING_FAILED" });
  assert.equal(disabled.calls.length, 1);
  for (const invalid of [
    { versionId: randomUUID() }, { workspaceId: randomUUID() }, { leaseId: randomUUID() }, { attempt: 1 },
    { expiresAt: new Date(Date.now() - 100).toISOString() }, { expiresAt: new Date(Date.now() + 60000).toISOString() },
    { url: "https://unconfigured.example.invalid/" }, { size: 30 * 1024 * 1024 },
  ]) {
    const mock = fixture(invalid);
    await assert.rejects(mock.getDocument());
    assert.equal(mock.calls.length, 1);
  }
});
test("leased transfer rejects revocation, corrupt or oversized bytes, wrong MIME, and redirects", async () => {
  for (const [response, error] of [
    [() => new Response(null, { status: 403 }), "FORBIDDEN"],
    [() => new Response("X".repeat(bytes.length), { headers: { "content-type": "text/plain" } }), "invalid_document"],
    [() => new Response("X".repeat(bytes.length + 1), { headers: { "content-type": "text/plain" } }), "invalid_document"],
    [() => new Response(bytes, { headers: { "content-type": "text/html" } }), "invalid_document"],
    [() => Response.redirect("https://unconfigured.example.invalid/"), "PROCESSING_FAILED"],
  ] as const) {
    const mock = fixture({}, response);
    await assert.rejects(mock.getDocument(), { message: error });
    assert.equal(mock.calls.length, 2);
  }
});

test("leased transfer reads and verifies the full 20 MiB engine limit", async () => {
  const large = Buffer.alloc(20 * 1024 * 1024, 65);
  const sha256 = createHash("sha256").update(large).digest("hex");
  const mock = fixture({ size: large.length, sha256 }, () => new Response(large, {
    headers: { "content-type": "text/plain", "content-length": String(large.length) },
  }));
  assert.deepEqual((await mock.getDocument()).bytes, large);
});
