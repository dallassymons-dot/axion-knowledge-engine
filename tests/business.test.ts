import assert from "node:assert/strict";
import { test } from "node:test";
import { readBusiness } from "../src/business/read.ts";
import { runKnowledge } from "../src/knowledge.ts";
import { parseKnowledgeRequest } from "../src/contract.ts";
import type { Broker } from "../src/broker.ts";
import type { BusinessEvidence } from "../src/business/evidence.ts";

const workspaceId = "af149cb6-5227-49c7-8cca-9e3d2f48599c";
const version = "7196331f-5464-45c7-9065-44e040b22331";
const requestId = "eac787c7-088f-4f56-821a-38e5855e0742";
const passage = "42817419-6793-4694-900d-acd911ee2964";
const date = "2026-12-15T12:00:00Z";
const grant = { workspaceId, domain: "commercial", accessRef: "fixture", permitted: true,
  fields: ["available_stock", "selling_price", "compatibility"], connections: ["erp", "documents"],
  sourceGrants: ["erp", "indexed"] };
const base = {
  workspaceId, domain: "commercial", accessRef: "fixture", system: "local-test", provider: "netsuite",
  source: "erp", connectionId: "erp", recordRef: "inventory-0042", subject: { kind: "item", id: "AX-0042" },
  field: "available_stock", value: { kind: "decimal", amount: "12", unit: "units" }, qualifiers: {},
  freshness: "live", observedAt: date, retrievedAt: date, current: true, allowed: true,
} satisfies BusinessEvidence;
const price = { ...base, field: "selling_price", recordRef: "price-0042",
  value: { kind: "decimal", amount: "87.55", currency: "CHF", unit: "per unit" }, qualifiers: { priceType: "selling", tax: "excluded" },
} satisfies BusinessEvidence;
const indexed = { ...base, field: "compatibility", provider: "manual", source: "indexed", connectionId: "documents",
  recordRef: "compatibility-0042", value: { kind: "text", text: "Brackets AF-42" }, document: { documentId: workspaceId, versionId: version, passageId: passage },
  freshness: "historical",
} satisfies BusinessEvidence;

const question = "How many AX-0042 units are available, what would five cost, and which accessories fit?";
const combinations = [
  ["all", 3, "437.75"], ["inventory-outage", 2, "437.75"], ["price-outage", 2, undefined],
  ["doc-outage", 2, "437.75"], ["stale-price", 2, undefined], ["wrong-sku", 2, undefined],
  ["tax-unknown", 3, undefined], ["per-pallet", 3, undefined], ["revoked-stock", 2, "437.75"],
  ["write-denied", 0, undefined],
] as const;
for (const [scenario, accepted, total] of combinations) {
  test(`cross-source ${scenario}`, async () => {
    const requested = [];
    const result = await readBusiness(scenario === "write-denied" ? "Create a sales order for AX-0042" : question, grant, async (read) => {
      requested.push(read.field);
      if ((scenario === "inventory-outage" && read.field === "available_stock") ||
        (scenario === "price-outage" && read.field === "selling_price") || (scenario === "doc-outage" && read.field === "compatibility"))
        return { status: "provider_failure" };
      let data: BusinessEvidence = read.field === "selling_price" ? price : read.field === "compatibility" ? indexed : base;
      if (read.field === "selling_price") {
        if (scenario === "stale-price") data = { ...price, freshness: "historical" };
        if (scenario === "wrong-sku") data = { ...price, subject: { kind: "item", id: "AX-00420" } };
        if (scenario === "tax-unknown") data = { ...price, qualifiers: { priceType: "selling", tax: "unknown" } };
        if (scenario === "per-pallet") data = { ...price, value: { ...price.value, unit: "per pallet" } };
      }
      if (read.field === "available_stock" && scenario === "revoked-stock") data = { ...base, allowed: false };
      return { status: "ok", records: [data] };
    }, { asOf: Date.parse(date) });
    assert.equal(result.replies.filter(({ status }) => status === "accepted").length, accepted);
    assert.equal(result.totals[0]?.amount, total);
    assert.equal(requested.length, scenario === "write-denied" ? 0 : 3);
    if (total) assert.equal(result.totals[0].recordRef, price.recordRef);
    if (scenario === "stale-price") assert.ok(result.replies.every((reply) => reply.status !== "accepted" || reply.request.field !== "selling_price"));
  });
}

test("cancelled or missing read grants produce no additional integration requests", async () => {
  let calls = 0;
  const controller = new AbortController();
  const result = await readBusiness(question, grant, async () => {
    calls++;
    controller.abort();
    return { status: "ok", records: [base] };
  }, { asOf: Date.parse(date), signal: controller.signal });
  assert.equal(calls, 1);
  assert.ok(result.replies.every(({ status }) => status === "unavailable"));
  await readBusiness(question, { ...grant, fields: [] }, async () => { throw new Error("unauthorised call"); }, { asOf: Date.parse(date) })
    .then(({ replies }) => assert.ok(replies.every(({ status }) => status === "denied")));
  await readBusiness(question, { ...grant, sourceGrants: [] }, async () => { throw new Error("unauthorised source"); }, { asOf: Date.parse(date) })
    .then(({ replies }) => assert.ok(replies.every(({ status }) => status === "denied")));
});

test("an explicit email provider and cache lifetime constrain the evidence", async () => {
  const mailGrant = { ...grant, fields: ["correspondence"], connections: ["mail"], sourceGrants: ["email"] };
  const record = { ...base, source: "email", provider: "outlook", connectionId: "mail", field: "correspondence",
    value: { kind: "text", text: "Please confirm dimensions." }, freshness: "cached", observedAt: "2026-12-15T11:59:30Z",
    email: { threadRef: "thread-52", messageRef: "message-12", messageAt: "2026-12-15T11:59:00Z" },
  } satisfies BusinessEvidence;
  const port = async () => ({ status: "ok", records: [record] });
  const options = { asOf: Date.parse(date), policy: { cacheMilliseconds: { correspondence: 60_000 } } };
  assert.equal((await readBusiness("What did Gmail say about AX-0042?", mailGrant, port, options)).replies[0]?.status, "invalid_evidence");
  const outlook = "What did Outlook say about AX-0042?";
  assert.equal((await readBusiness(outlook, mailGrant, port, options)).replies[0]?.status, "accepted");
  assert.equal((await readBusiness(outlook, mailGrant, port, { asOf: options.asOf })).replies[0]?.status, "stale");
});

test("comparable document and expert compatibility conflicts retain both references", async () => {
  const { document: _, ...approvedBase } = indexed;
  const approved = { ...approvedBase, source: "approved", provider: "expert", freshness: "approved", connectionId: "expert",
    recordRef: "expert-0042", value: { kind: "text", text: "Brackets AF-43" } } satisfies BusinessEvidence;
  const result = await readBusiness("Which approved accessories fit AX-0042 according to its catalogue?",
    { ...grant, connections: [...grant.connections, "expert"], sourceGrants: [...grant.sourceGrants, "approved"] },
    async ({ source }) => ({ status: "ok", records: [source === "approved" ? approved : indexed] }), { asOf: Date.parse(date) });
  assert.deepEqual(result.replies.map(({ status }) => status), ["conflict", "conflict"]);
  assert.deepEqual(result.conflicts[0]?.evidence.map(({ recordRef }) => recordRef), [indexed.recordRef, approved.recordRef]);
});

test("a missing CRM selector leaves an independently authorised stock lookup intact", async () => {
  const result = await readBusiness("How many AX-0042 units are available and who is the account owner?",
    { ...grant, fields: [...grant.fields, "account_owner"], sourceGrants: [...grant.sourceGrants, "crm"] },
    async ({ field }) => {
      assert.equal(field, "available_stock");
      return { status: "ok", records: [base] };
    }, { asOf: Date.parse(date) });
  assert.deepEqual(result.replies.map(({ status }) => status), ["accepted", "clarification"]);
});

function answerBroker(calls: string[], saved: unknown[]): Broker {
  return {
    async admit() { throw new Error("Test starts after admission"); },
    async document() { throw new Error("Document access is out of scope"); },
    async call(_token, route, input, schema) {
      calls.push(route);
      if (route === "trusted-match" && calls.length === 1) return schema.parse(null);
      if (route === "retrieve-v2") return schema.parse({ passages: [
        { documentId: workspaceId, versionId: version, passageId: passage, pageNumber: null,
          excerpt: "SKU: AX-0042 | Inlet: 27 mm", metadata: { title: "Fixture spec", categoryId: null, sourceKind: "manual",
            authority: "standard", effectiveAt: null, effectiveUntil: null, sheet: null, row: null } },
        { documentId: workspaceId, versionId: version, passageId: requestId, pageNumber: null,
          excerpt: "SKU: AX-0042 | Price: 15.00 | Currency: CHF", metadata: { title: "Dated list", categoryId: null, sourceKind: "manual",
            authority: "standard", effectiveAt: null, effectiveUntil: null, sheet: null, row: null } },
      ] });
      if (route === "save-answer-v2") { saved.push(input); return schema.parse({ messageId: version }); }
      throw new Error(`Unexpected test broker call ${route}`);
    },
  };
}
function ask(question: string) {
  return parseKnowledgeRequest({ version: "knowledge.v1", requestId, workspaceId, operation: "answer",
    payload: { question, conversationId: version, domain: "commercial" } });
}
test("public v1 answer asks for live pricing without retrieving or reusing historical evidence", async () => {
  const calls: string[] = [], saved: unknown[] = [];
  const result = await runKnowledge(ask("What is the current selling price for AX-0042?"), "fixture", answerBroker(calls, saved),
    ["retrieve-v2", "save-answer-v2"]);
  assert.deepEqual(calls, ["save-answer-v2"]);
  assert.equal((result as { state: string }).state, "unable_to_verify");
  assert.match(JSON.stringify(saved), /selling price.*integration unavailable/);
});
test("a mixed public answer retains documented facts and explicitly omits unavailable live price", async () => {
  const calls: string[] = [], saved: unknown[] = [];
  const result = await runKnowledge(ask("What is the inlet diameter and current selling price of AX-0042?"), "fixture", answerBroker(calls, saved),
    ["retrieve-v2", "save-answer-v2"]);
  assert.deepEqual(calls, ["retrieve-v2", "save-answer-v2"]);
  const { state, answer } = result as { state: string; answer: string };
  assert.equal(state, "partially_answered");
  assert.match(answer, /27 mm/);
  assert.doesNotMatch(answer, /15.00/);
});

test("a restricted follow-up does not read conversation context", async () => {
  const calls: string[] = [], saved: unknown[] = [];
  const result = await runKnowledge(ask("Does that model have a gross margin?"), "fixture", answerBroker(calls, saved),
    ["retrieve-v2", "save-answer-v2", "context"]);
  assert.deepEqual(calls, ["save-answer-v2"]);
  assert.equal((result as { state: string }).state, "unable_to_verify");
  assert.match(JSON.stringify(saved), /authorised read-only evidence/);
});
