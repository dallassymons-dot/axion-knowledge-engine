import { unsafeEvidence } from "../product-evidence.ts";
import { sameScope, type Intent, type Scope } from "./intent.ts";
import type { Approval, Source, SourceRef } from "./model.ts";

export function usableSource(scope: Scope, ref: SourceRef, sources: readonly Source[], now: number) {
  const matching = sources.filter((source) => sameScope(scope, source) && ref.passageId === source.passageId);
  const [source] = matching;
  return matching.length === 1 && ref.documentId === source.documentId && ref.versionId === source.versionId &&
    source.visible && source.current && source.state === "active" &&
    (!source.effectiveAt || Date.parse(source.effectiveAt) <= now) &&
    (!source.effectiveUntil || Date.parse(source.effectiveUntil) > now) &&
    !sources.some((other) => sameScope(scope, other) && other.documentId === source.documentId &&
      other.versionId !== source.versionId && other.current && other.state === "active");
}

export function needsReview(approval: Approval, now: number) {
  return approval.state === "expired" || approval.state === "stale" ||
    Boolean(approval.reviewAt && Date.parse(approval.reviewAt) <= now) ||
    Boolean(approval.expiresAt && Date.parse(approval.expiresAt) <= now);
}

export function assessApprovals(scope: Scope, intent: Intent, approvals: readonly Approval[],
  sources: readonly Source[], now: number): { state: "none" | "candidate" | "conflict"; approvalRefs: string[] } {
  const scoped = approvals.filter((approval) => sameScope(scope, approval));
  const matching = scoped.filter((approval) => scoped.filter(({ id }) => id === approval.id).length === 1 && approval.allowed &&
    approval.origin === "human" && approval.state === "active" && approval.authorRef && approval.approverRef &&
    Number.isFinite(now) && Date.parse(approval.approvedAt) <= now && !needsReview(approval, now) &&
    !unsafeEvidence(approval.value) && approval.intent.attribute === intent.attribute &&
    JSON.stringify(approval.intent.products) === JSON.stringify(intent.products) &&
    JSON.stringify(approval.intent.qualifiers) === JSON.stringify(intent.qualifiers) &&
    (!approval.needsSource || approval.sources.length > 0) &&
    approval.sources.every((source) => usableSource(scope, source, sources, now)));
  if (!matching.length) return { state: "none", approvalRefs: [] };
  const values = new Set(matching.map(({ value }) => value.normalize("NFC").toLowerCase().trim().replace(/\s+/gu, " ")));
  return { state: values.size > 1 ? "conflict" : "candidate", approvalRefs: [...new Set(matching.map(({ id }) => id))] };
}
