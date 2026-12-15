import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { checkedImage } from "./image.ts";

const ref = z.string().regex(/^[A-Za-z0-9_.:-]{1,120}$/u);
const time = z.iso.datetime({ offset: true });
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
export const scopeSchema = z.strictObject({ workspaceId: z.uuid(), actorId: z.uuid(), requestId: z.uuid() });
export type Scope = z.infer<typeof scopeSchema>;
export const sameScope = (a: Scope, b: Scope) =>
  a.workspaceId === b.workspaceId && a.actorId === b.actorId && a.requestId === b.requestId;

export const attachmentSchema = scopeSchema.extend({
  attachmentId: z.uuid(), versionId: z.uuid(), digest, mime: z.enum(["image/png", "image/jpeg", "application/pdf"]),
  bytes: z.int().min(1).max(20 * 1024 * 1024), expiresAt: time, receivedAt: time,
  purpose: z.enum(["question", "ingestion"]), allowed: z.boolean(), current: z.boolean(),
});
export type Attachment = z.infer<typeof attachmentSchema>;

export function authoriseAttachment(input: unknown, scope: Scope, bytes: Buffer, now: number, purpose: Attachment["purpose"]) {
  const result = attachmentSchema.safeParse(input);
  if (!result.success) return;
  const ref = result.data;
  if (!Number.isFinite(now) || !sameScope(ref, scope) || !ref.allowed || !ref.current || ref.purpose !== purpose ||
    Date.parse(ref.receivedAt) > now || Date.parse(ref.expiresAt) <= now || ref.bytes !== bytes.length ||
    !timingSafeEqual(Buffer.from(ref.digest, "hex"), createHash("sha256").update(bytes).digest())) return;
  try {
    if (ref.mime !== "application/pdf") checkedImage(bytes, ref.mime);
    else if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) return;
    return ref;
  } catch { return; }
}

export const providerCapabilities = ["text", "embeddings", "vision", "ocr", "transcription", "research"] as const;
export type Capability = typeof providerCapabilities[number];
export const providerGrantSchema = scopeSchema.extend({
  capability: z.enum(providerCapabilities), provider: ref, model: ref, grantId: ref,
  allowed: z.boolean(), expiresAt: time, consent: z.boolean(),
  inputLimit: z.int().min(1).max(20 * 1024 * 1024),
  timeoutMs: z.int().min(50).max(40_000),
  remainingCalls: z.int().min(0).max(8),
  allowedData: z.enum(["public_product_code", "approved_attachment", "approved_text", "approved_audio"]),
});
type ProviderGrant = z.infer<typeof providerGrantSchema>;

export function selectProvider(scope: Scope, request: {
  capability: Capability; grantId?: string; bytes: number; data: ProviderGrant["allowedData"];
}, grants: readonly unknown[], now: number) {
  if (!Number.isFinite(now) || !Number.isSafeInteger(request.bytes) || request.bytes < 1) return { status: "denied" } as const;
  if (request.capability === "ocr" && request.data === "approved_attachment")
    return { status: request.bytes <= 20 * 1024 * 1024 ? "local" : "denied" } as const;
  if (!request.grantId || grants.length > 12) return { status: "unavailable" } as const;
  const matching = grants.map((grant) => providerGrantSchema.safeParse(grant))
    .filter((entry) => entry.success && entry.data.grantId === request.grantId);
  if (matching.length !== 1 || !matching[0].success) return { status: "unavailable" } as const;
  const grant = matching[0].data;
  if (grant.capability !== request.capability) return { status: "unavailable" } as const;
  if (!sameScope(grant, scope) || !grant.allowed || !grant.consent || !grant.remainingCalls ||
    Date.parse(grant.expiresAt) <= now || grant.allowedData !== request.data || request.bytes > grant.inputLimit ||
    (request.capability === "research" && request.data !== "public_product_code") ||
    (request.capability === "transcription" && request.data !== "approved_audio") ||
    (request.capability === "vision" && request.data !== "approved_attachment")) return { status: "denied" } as const;
  return { status: "authorized", grant } as const;
}
