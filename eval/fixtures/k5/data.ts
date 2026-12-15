import { createHash } from "node:crypto";
import type { Scope } from "../../../src/multimodal/authorisation.ts";

export const uuid = (n: number) => `4bb986de-3193-4710-9724-${String(n).padStart(12, "0")}`;
export const scope: Scope = { workspaceId: uuid(1), actorId: uuid(2), requestId: uuid(3) };
export const at = "2026-12-15T08:00:00Z";
export const asOf = "2026-12-15T08:01:00Z";
export const expiresAt = "2026-12-15T08:05:00Z";
export const now = Date.parse(asOf);
export const candidateIds = ["LR-704S", "LR-705S", "LR/809-X", "LR.210B", "LR_125A", "LR-710", "LR-704",
  "LR704S", "LR704", "LR705", "AX420S", "LR210B"];
export const source = (value: string, i = 0) => ({
  passageId: uuid(400 + i), documentId: uuid(300 + i), versionId: uuid(200 + i), pageNumber: 1, excerpt: value,
});
export const record = (value: string, i = 0, features: string[] = []) =>
  ({ ...scope, allowed: true, current: true, features, source: source(value, i) });
export const catalogue = candidateIds.map((code, index) => record(`Model: ${code} | Accessory: LF-809`, index,
  index < 2 ? ["blue housing"] : index === 2 ? ["orange housing", "two gauges"] : []));
export const attachment = (bytes: Buffer, mime: string, purpose = "question") => ({
  ...scope, attachmentId: uuid(4), versionId: uuid(5), allowed: true, current: true, mime, purpose, receivedAt: at, expiresAt,
  bytes: bytes.length, digest: createHash("sha256").update(bytes).digest("hex"),
});
export const transcript = (text: string) => ({ ...scope, text, allowed: true, current: true, uncertain: false,
  observedAt: at, expiresAt, ref: uuid(10), language: "mixed" });
export const provider = { ...scope, grantId: "local-fixture-grant", allowed: true, consent: true, capability: "vision",
  expiresAt, remainingCalls: 1, inputLimit: 5 * 1024 * 1024, timeoutMs: 1000,
  allowedData: "approved_attachment", provider: "fixture", model: "fixture-vision" };
export const researchGrant = { ...scope, grantId: uuid(11), allowed: true, consent: true, expiresAt,
  publicProductCode: "LR-704S", hosts: [{ host: "manufacturer.example", authority: "manufacturer" },
    { host: "supplier.example", authority: "authorised_supplier" }] };
export const externalRow = { ...scope, grantId: researchGrant.grantId, ref: uuid(12), allowed: true, productCode: "LR-704S",
  foundBy: "authorised_hub_research", url: "https://manufacturer.example/manual/lr-704s.pdf",
  fetchedUrl: "https://manufacturer.example/manual/lr-704s.pdf", redirected: false, title: "Altrun manual",
  excerpt: "Rated motor voltage for LR-704S is 230 V.", authority: "manufacturer", retrievedAt: at };
