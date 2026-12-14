import { createReadStream } from "node:fs";
import { pathToFileURL } from "node:url";
import { collectBytes } from "../security.ts";
import { groupReviews, previewGaps } from "./gaps.ts";
import { gapKey, sameScope } from "./intent.ts";
import { snapshotSchema } from "./model.ts";
import { previewApprovalChecks, previewProactive } from "./proactive.ts";
import { assessApprovals } from "./trusted.ts";

const inputLimit = 1024 * 1024;

export function learningPreview(input: unknown) {
  const snapshot = snapshotSchema.parse(input);
  const { gaps, diagnostics, examined, omitted } = previewGaps(snapshot);
  const now = Date.parse(snapshot.asOf);
  // The Hub must independently authorise each recipient and confirm delivery idempotency.
  // Only issue and approval references are proposed, never names, addresses or message content.
  const notice = snapshot.reviews.flatMap((review) => {
    if (review.state !== "resolved" || !review.approvalRef) return [];
    const resolved = gaps.find((gap) => gap.key === review.gapKey && sameScope(gap.scope, review));
    // A resolved approval can suppress the discovery record entirely. In that case use the
    // reviewed intent, which is recorded by the source snapshot, never supplied by a model.
    const intent = resolved?.intent ?? review.intent;
    if (!intent || gapKey(review, intent, "question") !== review.gapKey) return [];
    const approved = assessApprovals(review, intent, snapshot.approvals, snapshot.sources, now);
    return approved.state === "candidate" && approved.approvalRefs.includes(review.approvalRef)
      ? [{ workspaceId: review.workspaceId, reviewRef: review.id, approvalRef: review.approvalRef }]
      : [];
  });
  return { mode: "dry_run" as const, asOf: snapshot.asOf, examined, diagnostics, gaps, omittedGaps: omitted,
    proposedReviews: groupReviews(gaps, snapshot.limits.groupSize),
    proactive: previewProactive(snapshot, gaps), approvalChecks: previewApprovalChecks(snapshot),
    notificationCandidates: [...new Map(notice.map((entry) => [JSON.stringify(entry), entry])).values()]
      .slice(0, snapshot.limits.recommendations),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4 || process.argv[2] !== "--dry-run")
    throw new Error("Pass --dry-run and an authorised local learning-preview snapshot");
  try {
    const bytes = await collectBytes(createReadStream(process.argv[3]), inputLimit);
    const input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    process.stdout.write(JSON.stringify(learningPreview(input), null, 2) + "\n");
  } catch {
    // Do not echo a path, source excerpt, actor identity or invalid field value into logs.
    process.stderr.write("Could not read a valid authorised learning-preview.v1 snapshot within 1 MiB.\n");
    process.exitCode = 1;
  }
}
