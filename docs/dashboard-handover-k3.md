# Dashboard handover — Knowledge Engine K3

Baseline [`afde9c6e21d366d3b20b56877437cf35a9657f31`](https://github.com/dallassymons-dot/axion-dashboard-website/tree/afde9c6e21d366d3b20b56877437cf35a9657f31), branch `feat/knowledge-broker-d71`. D7.1 already handles manually requested escalation, category/domain expert assignments, reassignment and rejection, correction issues, assigned-expert approval, original-requester Action Centre updates, and audited invalidation with expiry and replay checks. D7.1 persists answer-level missing details and evidence. D6/D7 document sync jobs do not schedule knowledge improvement. K3 adds an offline preview. The schemas below are proposed broker contracts for a later coordinated release.

## Scoped gap records, deduplication and grouped reviews

Today `escalate` and `correct` are confirmed user actions with request-level replay protection. Different admitted requests can still create equivalent reviews. Add separately negotiated capabilities on authorised admissions:

```ts
type Intent = { products: string[]; attribute: string; qualifiers: string[] };
type SourceRef = { passageId: UUID; versionId: UUID; documentId: UUID };
type GapBasis = { kind: "question"; messageId: UUID; missingAttribute: string }
  | { kind: "correction"; messageId: UUID; claimId: string; passageId?: UUID };
type UpsertGap = { eventId: UUID; basis: GapBasis; categoryId: UUID; intent: Intent;
  authorisedSources: SourceRef[]; proposedCertainty: "suspected" | "confirmed" };
type GapResult = { gapId: UUID; canonicalKey: string; state: "suspected" | "confirmed" | "in_review" | "resolved";
  occurrenceCount: number; reviewId?: UUID };
type CreateGroupedReview = { confirmationId: UUID; categoryId: UUID; gapIds: UUID[]; expectedRevisions: number[] };
type GroupedReview = { groupId: UUID; items: Array<{ gapId: UUID; reviewId: UUID }>;
  routing: "assigned" | "administrator_queue" };
```

`upsert-gap` accepts a bound existing message and at most 20 source refs. Limit intent to two exact products, one attribute and 40 bounded qualifiers. Verify the message's conversation ownership and citations, current workspace membership, product and domain grants, and category ownership. Use server-side evidence-coverage attestation before promoting a candidate to confirmed. Unknown or restricted evidence stays private. Do not import identity, priority, or confirmation from model output. Resolve approved aliases before generating a versioned key over tenant, domain, category, exact canonical products, attribute, conditions and issue type. Scope a correction key to the original message and claim, since claim IDs can repeat across messages.

Add a workspace-scoped gap table, a unique versioned fact-key constraint and a separate occurrence table unique on workspace and event ID. Store linked messages rather than copying private excerpts. Count distinct actors server-side. Keep one open review per gap using a partial unique index and a transaction that claims or inserts the gap, attaches occurrences, and reserves the review before creating Action Centre rows. `create-grouped-review` accepts at most six confirmed gaps with matching category, product and compatible conditions. Lock all gap rows in deterministic order, liveness-check the confirmation and revisions, resolve existing review ownership and eligible experts, and authorise the assignee for each gap. Keep distinct row links so partial resolution remains traceable. Audit assignments, CAS rejection, corrections and lifecycle changes. Prefer the existing manual queue when no eligible expert exists. The response gives no roster or private scope data to ordinary users.

Retain existing `escalate`, `correct` and approval shapes. Integration must cover simultaneous equivalent requests with different nonces, duplicate confirmation, stale revisions, actor/assignee revocation, wrong category, distinct variants and qualifiers, partial resolution, and archived citations. **Blocks** actual cross-request deduplication, grouped assignments and gap persistence.

## Structured approved-answer matching

Today D7.1 accepts exact question matches and revalidates source access, approval eligibility, review date, expiry, invalidation and cache replay. Extend the existing approval workflow to record authorised product/attribute/condition claims and explicit supersession. Preserve human source author and approval identity. Draft text stays unapproved. Add a separately negotiated read:

```ts
type MatchApprovedFacts = { intents: Intent[] }; // 1–8, bound to the admitted question
type ApprovedFact = { approvalId: UUID; factId: UUID; intent: Intent; value: string;
  sources: SourceRef[]; approvedAt: ISODateTime; reviewAt: ISODateTime | null;
  expiresAt: ISODateTime | null };
type ApprovedFactResult = { matches: ApprovedFact[]; unresolved: Intent[]; conflicts: Intent[] };
```

Validate exact products, permitted aliases, conditions, category, and domain against the admitted question and current actor. Limit results to current human-approved claims, including documentless claims only when policy permits them. Do not accept vector similarity alone. Add a versioned structured claim table with links to approvals, supporting source versions, supersession and explicit scope. Before persistence of any combined answer, lock or conditionally recheck approval IDs and source references, then bind those dependencies to the answer and replay cache. Extend correction review to link to the relevant claim and approval IDs. Use existing invalidation semantics rather than overwriting an approval. Audit structured claim publication and supersession. Preserve exact `trusted-match` as a v1 fallback.

Tests need English/German paraphrases, same-SKU different scope, unsupported fragments, mixed verified/unknown claims, approved conflicts, stale approval, reassignment, access revocation and cached replay after invalidation. **Blocks** production reuse beyond exact wording and structured correction propagation.

## Authorised analysis and grouped resolution notices

Today Dashboard owns the original requester's expert-answer notification, scheduling, Action Centre and delivery. K3 does not need a separate external notification channel. Add a bounded admin/worker admission and a negotiated snapshot read:

```ts
type ReadLearningSnapshot = { jobId: UUID; categoryId: UUID; cursor?: string; limit: number }; // 1–100
type LearningSnapshotResult = { snapshot: LearningPreviewV1; cursor: string | null };
type QueueGroupedResolutionNotice = { reviewId: UUID; approvalId: UUID; resolutionEventId: UUID };
type ResolutionNotice = { status: "queued" | "existing" | "unavailable"; eventId?: UUID };
```

`LearningPreviewV1` is the closed [engine snapshot schema](../src/learning/model.ts). The Hub must derive workspace, category, source visibility, confirmed coverage, review state and policy from trusted access, with opaque occurrence and actor refs. Bind job/cursor to a tenant, worker lease, policy revision and permitted domain. Use a scoped, expiring snapshot and enforce an upper bound on total pages, rows and jobs. For localisation keep authored evidence refs and canonical condition keys. Store preview runs separately, and require a manager confirmation event and current assignment scope before any optional review creation. Audit policy edits and promotion. Default flags keep proactive writes disabled.

For grouped notices, resolve employees from approved issue membership server-side, recheck access to the approval and evidence per employee, and reserve a unique workspace/review/approval/recipient event before using the existing Dashboard delivery path. Avoid notifying the original employee twice. Revalidate before delivery if access or approval was withdrawn. Preserve current original-requester notification. Test repeated resolutions, approval withdrawal after queueing, changed employee membership, duplicate cursor and exhausted/raced leases. **Blocks** automatic authorised scans and grouped resolution delivery. Offline preview remains usable.

The D7.2 leased file gateway and staged publication are still pending in this branch. The existing exact dependencies are recorded in the [K2 handover](dashboard-handover-k2.md). Hosted activation also needs a verified engine deployment, the Dashboard migration/feature rollout, a disposable pilot workspace, security review and an explicit approval for any production learning action.
