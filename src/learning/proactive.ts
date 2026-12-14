import { convert, decimal, equal } from "../decimal.ts";
import { unsafeEvidence } from "../product-evidence.ts";
import { gapKey, sameScope, type Scope } from "./intent.ts";
import type { Snapshot } from "./model.ts";
import { assessApprovals, needsReview, usableSource } from "./trusted.ts";
import type { Gap } from "./gaps.ts";

type FindingKind = "missing_expected_information" | "live_integration_required" | "limited_inspection" |
  "conflicting_information" | "duplicate_sources" | "outdated_information" | "approval_review" | "weak_sources" |
  "frequently_unanswered" | "frequently_disputed";
type Finding = { scope: Scope; kind: FindingKind; product?: string; attribute?: string; references?: string[];
  priority: "urgent" | "high" | "routine" };

function disagree(left: string, right: string) {
  const pattern = /^(-?\d+(?:[.,]\d+)?)\s+([\p{L}³°/]+)$/iu;
  const a = pattern.exec(left);
  const b = pattern.exec(right);
  if (!a || !b) return false;
  const first = decimal(a[1]);
  const second = decimal(b[1]);
  if (!first || !second) return false;
  const compatible = convert(second, b[2].toLowerCase(), a[2].toLowerCase());
  return Boolean(compatible && !equal(first, compatible));
}

export function previewProactive(snapshot: Snapshot, gaps: readonly Gap[]) {
  const now = Date.parse(snapshot.asOf);
  const findings: Finding[] = [];
  for (const product of snapshot.products) {
    const policy = snapshot.policies.find((policy) => sameScope(policy, product));
    if (!policy) continue;
    const scope = { workspaceId: product.workspaceId, domain: product.domain, categoryId: product.categoryId };
    for (const rule of policy.attributes) {
      if (rule.applicability === "not_applicable") continue;
      const base = { scope, product: product.identity, attribute: rule.name,
        priority: rule.importance === "critical" ? "urgent" as const : rule.importance === "important" ? "high" as const : "routine" as const };
      if (rule.applicability === "live_only") { findings.push({ ...base, kind: "live_integration_required" }); continue; }
      const facts = product.facts.filter((fact) => fact.attribute === rule.name && !unsafeEvidence(fact.value));
      const valid = facts.filter((fact) => fact.source && usableSource(scope, fact.source, snapshot.sources, now));
      const weak = facts.some((fact) => !fact.source);
      if (!valid.length) {
        findings.push({ ...base, kind: weak ? "weak_sources" : product.coverage === "complete" ?
          "missing_expected_information" : "limited_inspection" });
        continue;
      }
      if (weak) findings.push({ ...base, kind: "weak_sources" });
      const conflicting = valid.some((first, i) => valid.slice(i + 1).some((second) =>
        first.source!.documentId !== second.source!.documentId &&
        JSON.stringify(first.qualifiers) === JSON.stringify(second.qualifiers) &&
        disagree(first.value, second.value)));
      if (conflicting) findings.push({ ...base, kind: "conflicting_information" });
    }
  }
  const digests = new Map<string, { scope: Scope; versions: Set<string>; docs: Set<string> }>();
  for (const source of snapshot.sources) {
    if (!source.visible) continue;
    const scope = { workspaceId: source.workspaceId, domain: source.domain, categoryId: source.categoryId };
    if (source.current && (source.state === "stale" || source.state === "expired" ||
      (source.state === "active" && source.effectiveUntil && Date.parse(source.effectiveUntil) <= now)))
      findings.push({ scope, kind: "outdated_information", references: [source.versionId], priority: "high" });
    if (!source.digest || !usableSource(scope, source, snapshot.sources, now)) continue;
    const key = JSON.stringify([scope, source.digest]);
    const group = digests.get(key) ?? { scope, versions: new Set<string>(), docs: new Set<string>() };
    group.versions.add(source.versionId);
    group.docs.add(source.documentId);
    digests.set(key, group);
  }
  for (const { scope, docs, versions } of digests.values()) {
    if (docs.size > 1) findings.push({ scope, kind: "duplicate_sources", references: [...versions].sort(), priority: "routine" });
  }
  const checkedApprovals = new Set<string>();
  for (const approval of snapshot.approvals) {
    if (!approval.allowed || approval.origin !== "human" || !["active", "expired", "stale"].includes(approval.state) ||
      Date.parse(approval.approvedAt) > now || unsafeEvidence(approval.value) ||
      approval.sources.some((ref) => !usableSource(approval, ref, snapshot.sources, now))) continue;
    const scope = { workspaceId: approval.workspaceId, domain: approval.domain, categoryId: approval.categoryId };
    if (needsReview(approval, now)) findings.push({ scope, kind: "approval_review", references: [approval.id], priority: "high" });
    else if (approval.needsSource && !approval.sources.length)
      findings.push({ scope, kind: "weak_sources", references: [approval.id], priority: "high" });
    const key = gapKey(scope, approval.intent, "question")!;
    if (checkedApprovals.has(key)) continue;
    checkedApprovals.add(key);
    const matching = assessApprovals(scope, approval.intent, snapshot.approvals, snapshot.sources, now);
    if (matching.state === "conflict") findings.push({ scope, kind: "conflicting_information",
      product: approval.intent.products[0], attribute: approval.intent.attribute,
      references: matching.approvalRefs, priority: "high" });
  }
  for (const gap of gaps) {
    if (gap.state === "resolved" || gap.observationRefs.length < snapshot.limits.frequency) continue;
    findings.push({ scope: gap.scope, kind: gap.correction ? "frequently_disputed" : "frequently_unanswered",
      product: gap.intent.products[0], attribute: gap.intent.attribute, references: [gap.key], priority: gap.priority.level });
  }
  const unique = [...new Map(findings.map((finding) => [JSON.stringify(finding), finding])).values()];
  const rank = { urgent: 0, high: 1, routine: 2 };
  return { findings: unique.toSorted((a, b) => rank[a.priority] - rank[b.priority] ||
    JSON.stringify(a).localeCompare(JSON.stringify(b))).slice(0, snapshot.limits.recommendations),
    omitted: Math.max(0, unique.length - snapshot.limits.recommendations) };
}

export function previewApprovalChecks(snapshot: Snapshot) {
  const now = Date.parse(snapshot.asOf);
  return snapshot.approvalChecks.map(({ id, workspaceId, domain, categoryId, intents }) => {
    const scope = { workspaceId, domain, categoryId };
    const matches = intents.map((intent) => ({ intent, ...assessApprovals(scope, intent, snapshot.approvals, snapshot.sources, now) }));
    const count = matches.filter((entry) => entry.state === "candidate").length;
    const state = matches.some((entry) => entry.state === "conflict") ? "conflict" :
      count === 0 ? "none" : count === intents.length ? "candidate" : "partial";
    return { checkRef: id, state, matches };
  });
}
