# Dashboard handover — Knowledge Engine K2

Validated against Dashboard `feat/tech-desk-self-service` at `8a77192`. Its setup, document metadata, document version history and review management are available in the Hub. The engine-facing broker contract and answer candidate limit remain those of `f162853`. The changes below belong in the Dashboard repository.

## 1. Authorised hybrid retrieval and evidence metadata

**Current:** `retrieve` uses an embedding and exact tokens, with an eight-candidate cap for answers. It returns citation IDs and excerpt text. K2 reranks those returned candidates, so it cannot recover omitted passages or apply reliable historical and authority metadata.

**Proposed:** Add a broker-only `retrieve-v2` capability alongside the current `retrieve`. Use a closed request `{ query: string (1–4000), limit: integer (1–20), filters?: { categoryIds?: UUID[] (max 8), effectiveAt?: ISO datetime, sourceKinds?: string[] (max 8) } }`. Return `{ passages: Array<{ documentId: UUID, versionId: UUID, passageId: UUID, pageNumber: positive integer | null, excerpt: string, metadata: { title: string, categoryId: UUID | null, sourceKind: string | null, effectiveAt: ISO datetime | null, effectiveUntil: ISO datetime | null, authority: "approved" | "standard" | "unknown", sheet: string | null, row: positive integer | null } }> }`. Derive domain from admission. Derive any query expansion from admitted input and authorised context.

Extend the scoped SQL to union bounded full-text, exact SKU and same-model vector candidates. Add an indexed text-search column for the supported languages and structured SKU or alias keys where available. Use existing category and effective-date metadata when proven and add authority and source locator fields where absent. Preserve exact matches and conflicting versions of facts across distinct current sources. Never infer authority from upload time. Validate current tenant, conversation owner, document ACL, active version, category and domain inside every retrieval and citation lookup. Store the exact returned passage IDs under the capability. Keep the existing endpoint and response shape for K1/K2 clients.

Integration checks should cover exact and punctuated SKUs, German keywords, filters, limits, conflicts surviving reranking, revocation, wrong domain, same-workspace unauthorised actors, and stale evidence on replay. **Blocks** higher recall and metadata-aware decisions. The existing scoped endpoint remains usable for current v1 answers.

## 2. Persisted claims, calculations, partial answers and context

**Current:** `save-answer` independently validates whole literal paragraphs and their citation tuple. SQL persists verified, source-backed, conflicting and unable-to-verify states. Conversation history and previous source references are unavailable to the engine.

**Proposed:** Add `save-answer-v2` with the existing `conversationId`, `state`, `answer`, `citations` and optional `trustedAnswerId`, plus these fields:

```ts
type MissingDetail = { product: string | null; attribute: string; reason:
  "missing_evidence" | "ambiguous_product" | "missing_context" | "incompatible_inputs" };
type EvidenceRef = { passageId: string; versionId: string; documentId: string;
  pageNumber: number | null; quote: string };
type Claim = { id: string; product: string; attribute: string; value: string;
  unit: string | null; currency: string | null; qualifiers: Record<string, string>;
  evidence: EvidenceRef[] };
type Calculation = { method: "total" | "difference" | "percentage" | "conversion";
  operandClaimIds: string[]; quantity: number | null; result: string; unit: string };
type AnswerDetails = { claims: Claim[]; calculations: Calculation[];
  missing: MissingDetail[]; issueId?: string };
```

Bound claims and missing details to 20, calculations to 5, evidence per claim to 5, and quotes to 1800 characters each. Return `{ messageId: UUID }`. Use a coordinated public contract version or explicit capability negotiation for returning these fields to consumers. Persist claim-to-citation links and missing details atomically, with foreign keys tied to the message and workspace. Recheck passage membership, version and ACL per claim, including positive and negative qualifications. Validate all referenced operands and independently recompute each allowed method over exact decimals and explicit units, currency and conditions. A partial response must include both verified claim evidence and missing details. `awaiting_expert` requires the engine or Hub to have created or matched an authorised open issue for the conversation. Preserve `save-answer` and all v1 response shapes during migration.

Add a broker-only `context` operation using `{ conversationId: UUID, limit: integer (1–4) }`. Return `{ turns: Array<{ userMessageId: UUID, userQuestion: string (1–4000), sourceRefs: Array<{ passageId: UUID, documentId: UUID, versionId: UUID }> }> }` with no more than four turns and eight references per turn. Resolve actor, session, tenant and domain from admission. Validate ownership of the same conversation, exclude the new question and assistant-generated text, and filter references against current permissions and versions. Re-retrieve visible sources before using any facts. Keep context disabled for v1 engines.

Integration checks should cover multi-claim gaps, forged or edited operands, unsafe units or tax combinations, two employees in one workspace, revoked and superseded context, and forged review linkage. **Blocks** customer-visible calculations, missing-information details, persisted partial/awaiting states and follow-ups. Literal v1 citation answers remain compatible.

## 3. Trusted-answer invalidation

**Current:** `trusted-match` checks review/expiry dates and, when linked, the current document version. Documentless approvals can remain reusable after related business facts change. D5 review rejection and assignment manage open issues.

**Proposed:** Add an admin or authorised expert RPC `invalidate_trusted_answer({ tenant: UUID, answerId: UUID, reason: string (1–500) }) -> { answerId: UUID, invalidatedAt: ISO datetime }`. Store invalidation time, actor and an audited reason. Exclude invalidated IDs in both `trusted-match` and `tech_broker_cache_valid`, and protect stored answer visibility where it depends on that approval. Require active workspace membership, the relevant domain and assigned expert or Tech Desk management permission. Preserve exact trusted-match response shape. Verify wrong actor, wrong domain, documentless invalidation and replay after invalidation. **Blocks** reliable invalidation of documentless trusted answers.

## 4. Leased large-document transfer

**Current:** `document` streams the file through a Vercel Function. The engine accepts up to 20 MiB and Vercel limits its function response to 4.5 MB. K2 can read a lease-bound descriptor from the same broker callback when a dedicated HTTPS transfer origin is configured.

**Proposed:** Keep the existing `POST document` request and byte-response fallback. For an opted-in engine, return `Content-Type: application/vnd.axion.leased-document+json` with this closed descriptor:

```ts
{ workspaceId: UUID; documentId: UUID; versionId: UUID; jobId: UUID;
  leaseId: string; attempt: 1 | 2 | 3; ticket: string; expiresAt: ISO datetime;
  size: number; sha256: string; mime: string }
```

Use a descriptor under 4096 bytes, a ticket of 16–4096 bearer-safe characters, a lifetime no greater than 45 seconds and never beyond the lease expiry, and a size of 1–20 MiB. Persist or derive an integrity digest associated with the exact private object version. The engine fetches `GET /v1/knowledge/documents/{versionId}` from a distinct configured HTTPS origin with only the transfer ticket. Return the exact document MIME and bytes, preferably with exact Content-Length. The engine accepts no transfer URL or redirect from the descriptor and checks the byte count and SHA-256.

The transfer service must run outside the Vercel payload-limited path. Verify ticket and expiry and recheck the request capability, actor, active workspace, object/version binding, permissions and current worker lease before streaming bytes. Revoke issued tickets on lease loss or access changes and never expose storage-wide credentials to the engine. Public buckets and standalone presigned URLs lack the required live revocation check. Keep streaming v1 for unconfigured engines. Verify full 20 MiB, permission revoked between descriptor and fetch, wrong workspace/version, expiry, revoked lease, truncation, hash mismatch and redirect refusal. **Blocks** full-size hosted ingestion.

## 5. Atomic publication above the transport ceiling

**Current:** `complete` writes the version and activates it atomically. The engine caps the existing publication JSON at 4 MB and stops embedding further batches once it knows the cap was exceeded. The endpoint does not support staging.

**Proposed:** Add `stage-publication({ lease, index, records: PassageRecord[], sha256 }) -> { ok: true, index }` with each request below 4 MB and ordinals unique within a lease. Use the same `lease` and passage representation as v1, including body, page, ordinal and 1536-element embedding. Add `complete-staged({ lease, chunkCount, passageCount, model, contentSha256, manifestSha256 }) -> { jobId, status }` with the existing completion statuses. Define both chunk and manifest digests over canonical ordered payload bytes agreed by both sides. Stage under tenant, job, lease and attempt. Make same-digest retries idempotent and reject changed bytes for an existing index. In one final transaction, validate contiguity, hashes, bounds, model, job, current ACL and lease, insert all passages and embeddings, supersede the old version and activate the new one. Clean up orphan staging rows after lease expiry without affecting active versions. Preserve `complete` for smaller publications and older engines.

Integration checks should cover missing, duplicate and changed chunks, lease expiry during commit, revoked document access, rollback after invalid embeddings, and recovery after losing an acknowledgement. **Blocks** hosted publication of large extraction results.
