# Dashboard handover — Knowledge Engine K4

Baseline [`7bc5165d94faec9c575cc248d00c4e4d17caf091`](https://github.com/dallassymons-dot/axion-dashboard-website/tree/7bc5165), branch `feat/document-transport-d72`. D6/D7 support governed SharePoint, OneDrive and Drive document selection and synchronisation. D7.2 provides leased transfer and staged publication, which the engine now negotiates. The Dashboard catalogue lists NetSuite, HubSpot, Outlook and Gmail as planned. No read capability for their business records is available in this revision. K3 learning remains preview-only.

## Authorised business reads

Add one negotiated, read-only broker capability for initially supported providers and fields. The engine's [plan types](../src/business/plan.ts) and [closed response schema](../src/business/evidence.ts) describe the provider-neutral request and checked evidence. A proposed callback is:

```ts
type BusinessRead = {
  id: "read-1" | "read-2" | "read-3" | "read-4" | "read-5" | "read-6";
  source: "erp" | "crm" | "email";
  field: BusinessField;
  subject: { kind: "item" | "company" | "contact"; id: string } |
           { kind: "company"; exactName: string };
  filters: { warehouse?: string; subsidiary?: string; customerId?: string;
    currency?: string; region?: string; quantity?: number; pricing?: "standard" | "customer" | "tier";
    provider?: "outlook" | "gmail" };
  freshness: "current" | "observed";
  limit: 3;
};
type BusinessReadResult = { status: "ok"; records: BusinessEvidence[] } |
  { status: "disconnected" | "expired_authorisation" | "denied" | "provider_failure" |
    "rate_limited" | "not_found" | "ambiguous" | "unavailable" };
```

`BusinessField` is the closed `fields` list. `BusinessEvidence` is the closed `evidenceSchema` linked above. Validate a request as a subset of the original signed intent and authorised context. Bind scope, entitlement, integration connection, field and record permissions to the existing admission. Issue a request-scoped `accessRef` and include workspace, domain, access ref, current/allowed flags, typed value, opaque record reference, and trustworthy observation and retrieval timestamps in each returned row. The engine's grant projection lists permitted sources, fields and connections. Generate it server-side. IDs in the proposed query are selectors only. The Hub must check actual OAuth scopes and record ACLs on every read. A read grant on Tech Desk documents grants no CRM, ERP or email permissions.

- **NetSuite:** Start with exact item IDs, distinct inventory fields, date of expected replenishment and selling price. Map provider definitions to each field explicitly. Return warehouse and subsidiary when applicable. Bind customer, currency, region, quantity band, price type, tax and effective dates. Exclude purchase costs and margins. Use exact decimal strings and return denied or unavailable when a role or field meaning cannot be proven.
- **HubSpot:** Resolve company IDs separately from contact IDs. An exact name lookup must return ambiguity when multiple authorised matches exist. Start with account owner, deal and lead state, last contact and recorded next action. Return the requested field alone.
- **Outlook and Gmail:** Use separate consent and per-mailbox or organisational scope. Resolve relevant messages by approved product or customer references, at most three per read. Return opaque message/thread IDs, time, and a bounded excerpt or explicitly attributed delivery promise. Return a sender label only when authorised. Email content grants no access and never triggers an external action.

Allow at most six reads, three records per read, and a bounded wall deadline. No arbitrary URLs, queries, pagination or write routes. Deduplicate identical reads within a capability. Rate limits and effective policy belong to the Hub. A cache entry must be keyed by workspace, session or permission revision, product integration, connection, record field, qualifiers and scope. Invalidate it on revocation or disconnect. Cache age limits are explicit per field and every response labels cache provenance. A missing business record, provider outage or expired authorisation stays a diagnostic. Preserve access denial without revealing whether hidden records exist. Audit the actor, connection, read type, permitted fields and outcome. Keep credentials and unrelated raw payloads server-side.

## Verifiable business citations and persistence

D7.1 currently persists document-passage citations through `save-answer-v2`. K4 returns no business citations through that route. Add a negotiated save operation after agreeing the storage and public presentation contract:

```ts
type BusinessEvidenceRef = { readId: string; recordRef: string; field: BusinessField };
type BusinessClaim = { id: string; evidence: BusinessEvidenceRef[] };
type SaveBusinessAnswer = {
  conversationId: UUID;
  state: "source_backed" | "partially_answered" | "conflicting_information" | "unable_to_verify";
  documentClaims: D71Claim[];
  businessClaims: BusinessClaim[];
  calculations: Array<{ method: "unit_price_times_quantity"; claimId: string; quantity: number }>;
  missing: Array<{ field: BusinessField; reason: BusinessDiagnostic }>;
};
type SavedBusinessAnswer = { messageId: UUID };
```

Reserve a bounded record reference in the admitted read set. Store a typed snapshot and citation relation for each claim with system, field, permitted scope, observation time, retrieval time, qualifiers and connection. Keep requests idempotent by signed request ID and return the same message after an acknowledgement loss. In the save transaction recheck connection, actor session, field and record visibility, reference binding, and freshness. Recompute totals from the authorised unit price and quantity. Store tax treatments and source refs. Set retention by provider/tenant policy and deny reference replay after permission or token changes. Show unavailable or cached states explicitly. Retain the v1 document-citation envelope. Expose business details through a scoped Dashboard details surface after version coordination.

Test cross-workspace and same-workspace denial, exact model variants, CRM duplicate names, stale periods, email injection, revoked grants between read and save, replay after disconnect, expired caches, restricted costs, field confusion and partial failures. Scope category, mailbox, customer, subsidiary, currency and warehouse on both read and replay. Keep production K3 learning disabled. [K3 broker dependencies](dashboard-handover-k3.md)

## Hosted pilot

The Dashboard handover records hosted Supabase at Phase 4. D7.2 requires the D5 through D7.2 migrations `20261214150000`, `20261214160000`, `20261214170000`, `20261214180000` and `20261214190000` after approval and drift checks. Deploy the private transfer service and use its distinct HTTPS origin in `AXION_KNOWLEDGE_TRANSFER_ORIGIN` and `HUB_DOCUMENT_TRANSFER_ORIGIN`. Configure `AXION_KNOWLEDGE_TRANSFER_SECRET` on the Hub and transfer service. Use a disposable workspace to verify a signed full-size transfer, atomic activation, revocation and connector replacement before enabling `AXION_KNOWLEDGE_BROKER_D72_ENABLED` and `HUB_BROKER_D72_ENABLED` for customer traffic. Business-read activation separately requires consent, verified grants and field mappings for each live provider. [Dashboard D7.2 deployment contract](https://github.com/dallassymons-dot/axion-dashboard-website/blob/7bc5165/docs/knowledge-engine-handover-d72.md)
