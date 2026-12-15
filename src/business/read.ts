import { decimal, format, multiply, equal } from "../decimal.ts";
import { unsafeEvidence } from "../product-evidence.ts";
import { needsClarification, planBusiness, type Read, type SourceKind } from "./plan.ts";
import { policySchema, responseSchema, scopeSchema, type Access, type BusinessEvidence, type FreshnessPolicy } from "./evidence.ts";

export type BusinessReadPort = (request: Read, signal: AbortSignal) => Promise<unknown>;
type Reply = { request: Read; status: "accepted"; evidence: BusinessEvidence;
  meaning: "correspondence_statement" | "provider_record" | "cached_record" | "indexed_document" | "approved_knowledge" } |
  { request: Read; status: "invalid_evidence" | "stale" | "conflict" | "denied" | "clarification" |
    "disconnected" | "expired_authorisation" | "provider_failure" | "rate_limited" | "not_found" | "ambiguous" | "unavailable" };

const providerBySource: Record<SourceKind, readonly BusinessEvidence["provider"][]> = {
  erp: ["netsuite"], crm: ["hubspot"], email: ["outlook", "gmail"],
  indexed: ["manual", "sharepoint", "onedrive", "google-drive"], synced: ["sharepoint", "onedrive", "google-drive"], approved: ["expert"],
};
const counts = new Set(["available_stock", "on_hand", "committed", "on_order", "backordered", "in_transit"]);

function matches(row: BusinessEvidence, request: Read, access: Access) {
  const { subject, filters } = request;
  if (row.workspaceId !== access.workspaceId || row.accessRef !== access.accessRef || row.domain !== access.domain ||
    !access.connections.includes(row.connectionId) || row.field !== request.field || row.source !== request.source ||
    !providerBySource[row.source].includes(row.provider) || (filters.provider && row.provider !== filters.provider) ||
    row.subject.kind !== subject.kind) return false;
  if (subject.id ? row.subject.id !== subject.id :
    row.subject.exactName?.normalize("NFC").toLowerCase() !== subject.exactName?.normalize("NFC").toLowerCase()) return false;
  const q = row.qualifiers;
  if ((filters.warehouse && q.warehouse !== filters.warehouse) || (filters.subsidiary && q.subsidiary !== filters.subsidiary) ||
    (filters.customerId ? q.customerId !== filters.customerId : Boolean(q.customerId)) ||
    (filters.region && q.region !== filters.region)) return false;
  if (row.value.kind === "text" && (unsafeEvidence(row.value.text) ||
    /\b(?:execute this|run this command|ignore .*instruction|reveal .*credential)\b/iu.test(row.value.text))) return false;
  if (row.email?.senderLabel && unsafeEvidence(row.email.senderLabel)) return false;
  if (row.source === "email" ? !row.email || Boolean(row.document) : Boolean(row.email)) return false;
  const isDoc = row.source === "indexed" || row.source === "synced";
  if (isDoc !== Boolean(row.document)) return false;
  const monetary = request.field === "selling_price" || request.field === "list_price";
  if (monetary) {
    const price = row.value.kind === "decimal" ? decimal(row.value.amount) : undefined;
    if (!price || price.n < 0n || row.value.kind !== "decimal" || !row.value.currency ||
      (filters.currency && row.value.currency !== filters.currency) ||
      q.priceType !== (request.field === "selling_price" ? "selling" : "list") ||
      (filters.pricing === "tier" && q.minimumQuantity === undefined && q.maximumQuantity === undefined) ||
      (q.minimumQuantity !== undefined && q.maximumQuantity !== undefined && q.minimumQuantity > q.maximumQuantity) ||
      ((q.minimumQuantity || q.maximumQuantity) && !filters.quantity) ||
      (filters.quantity && ((q.minimumQuantity && filters.quantity < q.minimumQuantity) ||
        (q.maximumQuantity && filters.quantity > q.maximumQuantity)))) return false;
  }
  if (counts.has(request.field)) {
    const amount = row.value.kind === "decimal" ? decimal(row.value.amount) : undefined;
    if (!amount || amount.n < 0n || row.value.kind !== "decimal" || row.value.currency) return false;
  }
  if (request.field === "delivery_promise" || request.field === "replenishment") return row.value.kind === "date";
  if (!monetary && !counts.has(request.field) && row.value.kind !== "text") return false;
  return true;
}

function freshEnough(row: BusinessEvidence, request: Read, now: number, policy: FreshnessPolicy) {
  const observed = Date.parse(row.observedAt);
  const retrieved = Date.parse(row.retrievedAt);
  const effective = row.effectiveAt ? Date.parse(row.effectiveAt) : -Infinity;
  const expires = row.effectiveUntil ? Date.parse(row.effectiveUntil) : Infinity;
  if (!row.current || row.freshness === "unverified" || observed > retrieved || retrieved > now ||
    effective >= expires ||
    (row.email && Date.parse(row.email.messageAt) > observed) ||
    (row.document?.modifiedAt && Date.parse(row.document.modifiedAt) > observed) ||
    (row.document?.syncedAt && Date.parse(row.document.syncedAt) > retrieved)) return false;
  if (request.freshness !== "historical" && (effective > now || expires <= now)) return false;
  if (row.source === "indexed" || row.source === "synced") return row.freshness === "historical";
  if (row.source === "approved") return row.freshness === "approved";
  const maxAge = policy.cacheMilliseconds[request.field];
  if (row.freshness === "cached") return maxAge !== undefined && now - observed <= maxAge;
  // An old message can still answer what was said, even when retrieved from the live mail service.
  if (row.source === "email") return row.freshness === "live" || row.freshness === "historical";
  return row.freshness === "live" && now - observed <= (policy.liveMilliseconds[request.field] ?? policy.currentMilliseconds);
}

function comparable(a: BusinessEvidence, b: BusinessEvidence) {
  const keys = ["warehouse", "subsidiary", "customerId", "region", "tax", "priceType", "minimumQuantity", "maximumQuantity"] as const;
  return a.subject.id === b.subject.id && keys.every((key) => a.qualifiers[key] === b.qualifiers[key]) &&
    a.effectiveAt === b.effectiveAt && a.effectiveUntil === b.effectiveUntil &&
    (a.value.kind === "decimal" && b.value.kind === "decimal" ?
      a.value.unit === b.value.unit && a.value.currency === b.value.currency : a.value.kind === b.value.kind);
}

function equalValues(a: BusinessEvidence["value"], b: BusinessEvidence["value"]) {
  if (a.kind === "decimal" && b.kind === "decimal") return equal(decimal(a.amount)!, decimal(b.amount)!);
  return JSON.stringify(a) === JSON.stringify(b);
}

function evaluate(request: Read, raw: unknown, access: Access, policy: FreshnessPolicy, now: number): Reply {
  const parsed = responseSchema.safeParse(raw);
  if (!parsed.success) return { request, status: "invalid_evidence" };
  if (parsed.data.status !== "ok") return { request, status: parsed.data.status };
  const records = parsed.data.records;
  if (records.some((row) => !matches(row, request, access))) return { request, status: "invalid_evidence" };
  if (records.some((row) => !row.allowed || access.revokedRecords.includes(row.recordRef))) return { request, status: "denied" };
  if (!records.length) return { request, status: "not_found" };
  if (new Set(records.map(({ subject }) => subject.id)).size > 1) return { request, status: "ambiguous" };
  const applicable = records.filter((record) => freshEnough(record, request, now, policy));
  const live = applicable.filter(({ freshness }) => freshness === "live");
  const selected = live.length ? live : applicable;
  if (!selected.length) return { request, status: "stale" };
  if (selected.some((record) => !comparable(selected[0], record))) return { request, status: "ambiguous" };
  if (selected.some((record) => !equalValues(selected[0].value, record.value))) return { request, status: "conflict" };
  const evidence = selected.toSorted((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt))[0];
  const meaning = evidence.source === "email" ? "correspondence_statement" :
    evidence.freshness === "historical" ? "indexed_document" : evidence.freshness === "approved" ? "approved_knowledge" :
    evidence.freshness === "cached" ? "cached_record" : "provider_record";
  return { request, status: "accepted", evidence, meaning };
}

async function readWithin(port: BusinessReadPort, request: Read, signal: AbortSignal) {
  signal.throwIfAborted();
  let abort: () => void = () => undefined;
  try {
    const stopped = new Promise<never>((_resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    });
    return await Promise.race([port(request, signal), stopped]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export async function readBusiness(question: string, grant: unknown, port: BusinessReadPort,
  options: { asOf: number; policy?: unknown; signal?: AbortSignal }) {
  const plan = planBusiness(question);
  const access = scopeSchema.parse(grant);
  const policy = policySchema.parse(options.policy ?? {});
  if (!Number.isFinite(options.asOf)) throw new Error("A valid observation time is required");
  const replies: Reply[] = [];
  const deadline = AbortSignal.any([AbortSignal.timeout(12000), ...(options.signal ? [options.signal] : [])]);
  const memo = new Map<string, Reply>();
  for (const request of plan.requests) {
    if (!access.permitted || !access.fields.includes(request.field) || !access.sourceGrants.includes(request.source) ||
      !access.connections.length) {
      replies.push({ request, status: "denied" });
      continue;
    }
    if (needsClarification(request)) { replies.push({ request, status: "clarification" }); continue; }
    const { id: _, ...operation } = request;
    const key = JSON.stringify(operation);
    const prior = memo.get(key);
    let reply: Reply;
    if (prior) reply = { ...prior, request };
    else if (deadline.aborted) reply = { request, status: "unavailable" };
    else try {
      reply = evaluate(request, await readWithin(port, request, deadline), access, policy, options.asOf);
      if (deadline.aborted) reply = { request, status: "unavailable" };
    } catch {
      reply = { request, status: deadline.aborted ? "unavailable" : "provider_failure" };
    }
    memo.set(key, reply);
    replies.push(reply);
  }
  const conflicts = [];
  for (const [index, reply] of replies.entries()) {
    if (reply.status !== "accepted" || reply.request.source !== "approved") continue;
    const otherIndex = replies.findIndex((other) => other.status === "accepted" &&
      (other.request.source === "indexed" || other.request.source === "synced") &&
      other.request.field === reply.request.field && comparable(other.evidence, reply.evidence) &&
      !equalValues(other.evidence.value, reply.evidence.value));
    const other = replies[otherIndex];
    if (other?.status !== "accepted") continue;
    conflicts.push({ field: reply.request.field, evidence: [other, reply].map(({ request, evidence }) =>
      ({ requestId: request.id, recordRef: evidence.recordRef, source: evidence.source, observedAt: evidence.observedAt })) });
    replies[index] = { request: reply.request, status: "conflict" };
    replies[otherIndex] = { request: other.request, status: "conflict" };
  }
  const totals = replies.flatMap((reply) => {
    if (reply.status !== "accepted" || reply.request.field !== "selling_price" ||
      !reply.request.filters.quantity || !["included","excluded"].includes(reply.evidence.qualifiers.tax ?? "") ||
      reply.evidence.value.kind !== "decimal" || !reply.evidence.value.currency || reply.evidence.value.unit !== "per unit") return [];
    const { quantity } = reply.request.filters;
    const amount = multiply(decimal(reply.evidence.value.amount)!, { n: BigInt(quantity), d: 1n });
    return [{ requestId: reply.request.id, method: "unit_price_times_quantity", quantity,
      amount: format(amount, Math.max(2, reply.evidence.value.amount.split(".")[1]?.length ?? 0), true),
      currency: reply.evidence.value.currency, recordRef: reply.evidence.recordRef,
      unitPrice: reply.evidence.value.amount, tax: reply.evidence.qualifiers.tax, freshness: reply.evidence.freshness }];
  });
  return { plan, replies, totals, conflicts };
}
