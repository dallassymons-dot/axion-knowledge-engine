import { z } from "zod";

const ref = z.string().regex(/^[A-Za-z0-9_.:-]{1,120}$/u);
const date = z.iso.datetime({ offset: true });
const text = (max: number) => z.string().trim().min(1).max(max);
const scope = z.strictObject({
  workspaceId: ref, domain: z.enum(["general", "technical", "financial", "commercial"]), categoryId: ref,
});
const scopeFields = scope.shape;
const intent = z.strictObject({ products: z.array(text(80)).max(2), attribute: text(80), qualifiers: z.array(text(100)).max(40) });
const sourceTuple = z.strictObject({ passageId: ref, versionId: ref, documentId: ref });
const lookupState = z.enum(["active", "expired", "invalidated", "superseded", "draft", "stale"]);
const referencedSource = sourceTuple.extend({
  ...scopeFields, visible: z.boolean(), current: z.boolean(), state: lookupState,
  digest: z.string().regex(/^[a-f0-9]{64}$/u).optional(), effectiveAt: date.optional(), effectiveUntil: date.optional(),
});

export const observationSchema = z.strictObject({
  ...scopeFields, id: ref, question: text(4000), observedAt: date, actorRef: ref.optional(),
  outcome: z.enum(["answered", "partial", "unanswered", "conflict", "provider_failure", "infrastructure_failure", "access_denied"]),
  coverage: z.enum(["complete", "bounded", "unsearched"]),
  missingAttribute: text(80).optional(),
  // Complete means an authorised, scoped inventory explicitly attested coverage of this fact.
  // A successful bounded vector search cannot supply this attestation.
  knownOutdated: z.boolean().optional(),
  integrationFailure: z.enum(["disconnected", "expired_authorisation", "denied", "provider_failure", "rate_limited", "not_found", "ambiguous", "stale", "unavailable"]).optional(),
  inputProcessingFailure: z.enum(["ocr_failure", "vision_failure", "unidentified_image", "voice_failure", "research_failure"]).optional(),
  liveIntegrationUnavailable: z.boolean().optional(),
  evidence: z.array(sourceTuple).max(20).default([]),
  kind: z.enum(["question", "correction"]).default("question"),
  claimId: ref.optional(), answerRef: ref.optional(),
});

const expert = z.strictObject({
  ...scopeFields, id: ref, role: z.enum(["assigned", "department_owner"]),
  products: z.array(text(80)).max(40).default([]), active: z.boolean(), authorised: z.boolean(),
  available: z.boolean().optional(), openReviews: z.int().min(0).max(100000).optional(),
});
const review = z.strictObject({
  ...scopeFields, id: ref, gapKey: z.string().regex(/^[a-f0-9]{64}$/u), ownerId: ref.optional(),
  state: z.enum(["open", "resolved", "rejected"]), approvalRef: ref.optional(), intent: intent.optional(), resolvedAttributes: z.array(text(80)).max(20).default([]),
});
const approval = z.strictObject({
  ...scopeFields, id: ref, intent, value: text(1000), state: lookupState, allowed: z.boolean(),
  authorRef: ref, approverRef: ref, origin: z.enum(["human", "ai"]), approvedAt: date,
  reviewAt: date.optional(), expiresAt: date.optional(), needsSource: z.boolean(),
  sources: z.array(sourceTuple).max(5),
});

const declaredFact = z.strictObject({
  attribute: text(80), qualifiers: z.array(text(100)).max(40).default([]), value: text(360),
  source: sourceTuple.optional(),
});
const product = z.strictObject({
  ...scopeFields, identity: text(80), coverage: z.enum(["complete", "bounded"]), facts: z.array(declaredFact).max(100),
});
const policy = z.strictObject({
  ...scopeFields, attributes: z.array(z.strictObject({
    name: text(80), applicability: z.enum(["required", "not_applicable", "live_only"]),
    importance: z.enum(["routine", "important", "critical"]),
  })).max(30),
});

export const snapshotSchema = z.strictObject({
  version: z.literal("learning-preview.v1"), asOf: date,
  observations: z.array(observationSchema).max(200).default([]),
  experts: z.array(expert).max(200).default([]),
  reviews: z.array(review).max(200).default([]),
  sources: z.array(referencedSource).max(400).default([]),
  approvals: z.array(approval).max(200).default([]),
  approvalChecks: z.array(scope.extend({ id: ref, intents: z.array(intent).min(1).max(8) })).max(20).default([]),
  products: z.array(product).max(100).default([]),
  policies: z.array(policy).max(40).default([]),
  limits: z.strictObject({
    recommendations: z.int().min(1).max(100).default(40),
    groupSize: z.int().min(1).max(6).default(4),
    maxExpertLoad: z.int().min(1).max(100).default(15),
    frequency: z.int().min(2).max(200).default(3),
  }).default({ recommendations: 40, groupSize: 4, maxExpertLoad: 15, frequency: 3 }),
});
export type Snapshot = z.infer<typeof snapshotSchema>;
export type Observation = z.infer<typeof observationSchema>;
export type Expert = Snapshot["experts"][number];
export type Review = Snapshot["reviews"][number];
export type Approval = Snapshot["approvals"][number];
export type Source = Snapshot["sources"][number];
export type SourceRef = z.infer<typeof sourceTuple>;
