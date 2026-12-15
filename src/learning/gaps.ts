import { unsafeEvidence } from "../product-evidence.ts";
import { understand } from "../query.ts";
import { gapKey, normaliseIntent, sameScope, type Intent, type Scope } from "./intent.ts";
import type { Observation, Snapshot } from "./model.ts";
import { assessApprovals, usableSource } from "./trusted.ts";
import { routeExpert, type RouteSuggestion } from "./routing.ts";

type Diagnostic = "provider_failure" | "infrastructure_failure" | "access_restricted" | "resolved" |
  "ambiguous_question" | "insufficient_context" | "live_integration_unavailable" | "insufficient_retrieval" |
  NonNullable<Observation["inputProcessingFailure"]> | "disconnected" | "expired_authorisation" | "rate_limited" | "not_found" | "ambiguous" | "stale" | "unavailable";
type GapKind = "missing_product_information" | "missing_specification" | "missing_compatibility" |
  "missing_commercial" | "missing_procedure" | "missing_warranty" | "contradictory_information" |
  "outdated_information" | "disputed_claim";
export type Classification = { kind: Diagnostic | GapKind; certainty: "diagnostic" | "suspected" | "confirmed"; intent?: Intent };
const diagnostic = (kind: Diagnostic): Classification => ({ kind, certainty: "diagnostic" });
const attributeKinds: Record<string, GapKind> = {
  product: "missing_product_information", accessory: "missing_compatibility", price: "missing_commercial",
  procedure: "missing_procedure", warranty: "missing_warranty", availability: "missing_commercial",
};

export function classify(observation: Observation, approvalState: "candidate" | "conflict" | "none" = "none",
  corroborated = false): Classification {
  if (observation.inputProcessingFailure) return diagnostic(observation.inputProcessingFailure);
  if (observation.integrationFailure) return diagnostic(observation.integrationFailure === "denied" ? "access_restricted" : observation.integrationFailure);
  switch (observation.outcome) {
    case "provider_failure": return diagnostic("provider_failure");
    case "infrastructure_failure": return diagnostic("infrastructure_failure");
    case "access_denied": return diagnostic("access_restricted");
    case "answered": if (observation.kind !== "correction") return diagnostic("resolved"); break;
  }
  if (unsafeEvidence(observation.question)) return diagnostic("ambiguous_question");
  if (observation.liveIntegrationUnavailable && observation.kind !== "correction") return diagnostic("live_integration_unavailable");
  if (observation.kind === "correction" && (!observation.claimId || !observation.answerRef)) return diagnostic("ambiguous_question");
  if (observation.outcome === "partial" && !observation.missingAttribute) return diagnostic("insufficient_retrieval");
  const intent = normaliseIntent(observation.question, observation.missingAttribute);
  if (!intent) return diagnostic(/\b(?:would .* cost|that|those two|larger model|auf deutsch|das auf)\b/iu.test(observation.question) ?
    "insufficient_context" : "ambiguous_question");
  if (observation.kind === "correction") return { kind: "disputed_claim", certainty: corroborated ? "confirmed" : "suspected", intent };
  if (intent.attribute === "availability" && intent.qualifiers.includes("current"))
    return diagnostic("live_integration_unavailable");
  if (approvalState === "conflict" || observation.outcome === "conflict") {
    return { kind: "contradictory_information", certainty: approvalState === "conflict" || corroborated ? "confirmed" : "suspected", intent };
  }
  if (approvalState === "candidate") return diagnostic("resolved");
  if (understand(observation.question).calculation && !observation.missingAttribute) return diagnostic("insufficient_retrieval");
  if (observation.knownOutdated) return { kind: "outdated_information", certainty: "suspected", intent };
  if (observation.coverage === "unsearched") return diagnostic("insufficient_retrieval");
  return { kind: attributeKinds[intent.attribute] ?? "missing_specification",
    certainty: observation.coverage === "complete" ? "confirmed" : "suspected", intent };
}

type Priority = { level: "urgent" | "high" | "routine"; reason: string };
export type Gap = {
  scope: Scope; key: string; intent: Intent; kind: GapKind; certainty: "suspected" | "confirmed";
  observationRefs: string[]; affectedCount: number; createdAt: string; updatedAt: string;
  evidence: Observation["evidence"]; correction?: { answerRef: string; claimId: string };
  state: "proposed" | "existing_review" | "resolved"; reviewRef?: string;
  priority: Priority; routing: RouteSuggestion;
};

function priority(gap: Gap, snapshot: Snapshot): Priority {
  const expectation = snapshot.policies.find((policy) => sameScope(policy, gap.scope))?.attributes
    .find(({ name }) => name === gap.intent.attribute);
  if (gap.certainty === "confirmed" && expectation?.importance === "critical")
    return { level: "urgent", reason: "Category policy marks this information critical" };
  if (gap.kind === "contradictory_information" || gap.kind === "disputed_claim")
    return { level: "high", reason: "A current answer or source needs review" };
  if (gap.certainty === "confirmed" && (expectation?.importance === "important" ||
    gap.affectedCount >= snapshot.limits.frequency || gap.observationRefs.length >= snapshot.limits.frequency))
    return { level: "high", reason: "Category priority or recurring unanswered questions" };
  return { level: "routine", reason: gap.certainty === "suspected" ? "Check evidence coverage before requesting review" : "Scoped information remains missing" };
}

export function previewGaps(snapshot: Snapshot) {
  const groups = new Map<string, { gap: Gap; affected: Set<string> }>();
  const seen = new Set<string>();
  const diagnostics: Partial<Record<Diagnostic, number>> = {};
  const now = Date.parse(snapshot.asOf);
  for (const observation of snapshot.observations) {
    const identity = JSON.stringify([observation.workspaceId, observation.id]);
    if (seen.has(identity) || Date.parse(observation.observedAt) > now) continue;
    seen.add(identity);
    const scope: Scope = { workspaceId: observation.workspaceId, domain: observation.domain, categoryId: observation.categoryId };
    const proposedIntent = normaliseIntent(observation.question, observation.missingAttribute);
    const mayRead = !observation.inputProcessingFailure && !observation.integrationFailure && observation.outcome !== "access_denied" && observation.outcome !== "provider_failure" &&
      observation.outcome !== "infrastructure_failure";
    const approved = mayRead && proposedIntent ? assessApprovals(scope, proposedIntent, snapshot.approvals, snapshot.sources, now).state : "none";
    const evidence = mayRead ? observation.evidence.filter((ref) => usableSource(scope, ref, snapshot.sources, now)) : [];
    const corroborated = observation.kind === "correction" ? evidence.length > 0 : new Set(evidence.map(({ documentId }) => documentId)).size >= 2;
    const result = classify(observation, approved, corroborated);
    if (result.certainty === "diagnostic") {
      const kind = result.kind as Diagnostic;
      diagnostics[kind] = (diagnostics[kind] ?? 0) + 1;
      continue;
    }
    const intent = result.intent!;
    const key = gapKey(scope, intent, observation.kind, observation.claimId, observation.answerRef);
    if (!key) continue;
    let group = groups.get(key);
    if (!group) {
      const gap: Gap = { scope, key, intent, kind: result.kind as GapKind, certainty: result.certainty,
        observationRefs: [], affectedCount: 0, createdAt: observation.observedAt, updatedAt: observation.observedAt, evidence: [],
        ...(observation.kind === "correction" ? { correction: { answerRef: observation.answerRef!, claimId: observation.claimId! } } : {}),
        state: "proposed", priority: { level: "routine", reason: "" }, routing: { expertRef: null, reason: "manual" } };
      group = { gap, affected: new Set() };
      groups.set(key, group);
    }
    const { gap } = group;
    gap.observationRefs.push(observation.id);
    if (observation.actorRef) group.affected.add(observation.actorRef);
    if (result.certainty === "confirmed") gap.certainty = "confirmed";
    if (result.kind === "contradictory_information") gap.kind = "contradictory_information";
    gap.createdAt = Date.parse(observation.observedAt) < Date.parse(gap.createdAt) ? observation.observedAt : gap.createdAt;
    gap.updatedAt = Date.parse(observation.observedAt) > Date.parse(gap.updatedAt) ? observation.observedAt : gap.updatedAt;
    gap.evidence = [...new Map([...gap.evidence, ...evidence].map((source) => [JSON.stringify(source), source])).values()].slice(0, 20);
  }
  const gaps = [...groups.values()].map(({ gap, affected }) => {
    gap.affectedCount = affected.size;
    const reviews = snapshot.reviews.filter((review) => review.gapKey === gap.key && sameScope(review, gap.scope));
    const open = reviews.filter((review) => review.state === "open");
    const resolved = reviews.find((review) => review.state !== "rejected" && (review.resolvedAttributes.length ?
      review.resolvedAttributes.includes(gap.intent.attribute) : review.state === "resolved"));
    // Do not propose another review when historical or concurrent open reviews already cover the gap.
    if (resolved) {
      gap.state = "resolved";
      gap.reviewRef = resolved.id;
    } else if (open.length) {
      gap.state = "existing_review";
      if (open.length === 1) gap.reviewRef = open[0].id;
    }
    gap.routing = routeExpert(gap.scope, gap.intent, snapshot.experts, open.length === 1 ? open[0] : undefined,
      snapshot.limits.maxExpertLoad, gap.certainty === "confirmed" && gap.state !== "resolved" && open.length <= 1);
    gap.priority = priority(gap, snapshot);
    return gap;
  });
  const levels = { urgent: 0, high: 1, routine: 2 } as const;
  const sorted = gaps.toSorted((a, b) => levels[a.priority.level] - levels[b.priority.level] ||
    b.affectedCount - a.affectedCount || b.observationRefs.length - a.observationRefs.length || a.key.localeCompare(b.key));
  return { gaps: sorted.slice(0, snapshot.limits.recommendations), omitted: Math.max(0, sorted.length - snapshot.limits.recommendations),
    diagnostics, examined: seen.size };
}

export function groupReviews(gaps: readonly Gap[], size: number) {
  const packs = new Map<string, Gap[][]>();
  for (const gap of gaps) {
    if (gap.state !== "proposed" || gap.certainty !== "confirmed" || !gap.routing.expertRef ||
      gap.kind === "disputed_claim" || gap.kind === "contradictory_information" || gap.intent.products.length !== 1) continue;
    const key = JSON.stringify([gap.scope.workspaceId, gap.scope.domain, gap.scope.categoryId,
      gap.intent.products, gap.intent.qualifiers, gap.routing.expertRef]);
    const bins = packs.get(key) ?? [];
    const last = bins.at(-1);
    if (last && last.length < size) last.push(gap);
    else bins.push([gap]);
    packs.set(key, bins);
  }
  return [...packs.values()].flat().map((members) => ({
    workspaceId: members[0].scope.workspaceId, domain: members[0].scope.domain, categoryId: members[0].scope.categoryId,
    products: members[0].intent.products, expertRef: members[0].routing.expertRef!,
    items: members.map(({ key, intent, observationRefs }) => ({ key, attribute: intent.attribute, observationRefs })),
  }));
}
