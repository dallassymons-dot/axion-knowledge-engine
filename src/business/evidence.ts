import { z } from "zod";
import { fields, sources } from "./plan.ts";

const text = (limit: number) => z.string().trim().min(1).max(limit);
const opaque = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,179}$/u)
  .refine((value) => !value.includes("//") && !value.split("/").includes(".."));
const date = z.iso.datetime({ offset: true });
export const providers = ["netsuite", "hubspot", "outlook", "gmail", "sharepoint", "onedrive", "google-drive", "manual", "expert"] as const;
export const fieldSchema = z.enum(fields);
export const sourceSchema = z.enum(sources);
export const scopeSchema = z.strictObject({
  workspaceId: z.uuid(), accessRef: opaque, domain: z.enum(["general", "technical", "financial", "commercial"]),
  permitted: z.boolean(),
  sourceGrants: z.array(sourceSchema).max(6),
  fields: z.array(fieldSchema).max(25),
  connections: z.array(opaque).max(20),
  revokedRecords: z.array(opaque).max(50).default([]),
});
export const policySchema = z.strictObject({
  currentMilliseconds: z.int().positive().max(3_600_000).default(300_000),
  liveMilliseconds: z.partialRecord(fieldSchema, z.int().positive().max(3_600_000)).default({}),
  cacheMilliseconds: z.partialRecord(fieldSchema, z.int().positive().max(3_600_000)).default({}),
});
export const diagnostics = ["disconnected", "expired_authorisation", "denied", "provider_failure", "rate_limited",
  "not_found", "ambiguous", "unavailable"] as const;
export const evidenceSchema = z.strictObject({
  workspaceId: z.uuid(), accessRef: opaque, domain: scopeSchema.shape.domain,
  source: sourceSchema, provider: z.enum(providers), system: opaque, connectionId: opaque, recordRef: opaque,
  subject: z.strictObject({
    kind: z.enum(["item", "company", "contact", "policy"]), id: opaque, exactName: text(120).optional(),
  }),
  field: fieldSchema,
  value: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("decimal"), amount: z.string().regex(/^-?\d{1,16}(?:\.\d{1,6})?$/u), unit: text(32), currency: z.string().regex(/^[A-Z]{3}$/u).optional() }),
    z.strictObject({ kind: z.literal("text"), text: text(600) }),
    z.strictObject({ kind: z.literal("date"), date: z.iso.date() }),
  ]),
  freshness: z.enum(["live", "cached", "historical", "approved", "unverified"]),
  observedAt: date, retrievedAt: date, effectiveAt: date.optional(), effectiveUntil: date.optional(),
  qualifiers: z.strictObject({
    warehouse: opaque.optional(), subsidiary: opaque.optional(), customerId: opaque.optional(), region: text(12).optional(),
    tax: z.enum(["included", "excluded", "unknown"]).optional(), priceType: z.enum(["selling", "list"]).optional(),
    minimumQuantity: z.int().positive().max(100000).optional(), maximumQuantity: z.int().positive().max(100000).optional(),
  }).default({}),
  current: z.boolean(), allowed: z.boolean(),
  document: z.strictObject({ documentId: z.uuid(), versionId: z.uuid(), passageId: z.uuid(),
    modifiedAt: date.optional(), syncedAt: date.optional() }).optional(),
  email: z.strictObject({ threadRef: opaque, messageRef: opaque, senderLabel: text(120).optional(), messageAt: date }).optional(),
});
export const responseSchema = z.union([
  z.strictObject({ status: z.literal("ok"), records: z.array(evidenceSchema).max(3) }),
  z.strictObject({ status: z.enum(diagnostics) }),
]);
export type BusinessEvidence = z.infer<typeof evidenceSchema>;
export type Access = z.infer<typeof scopeSchema>;
export type FreshnessPolicy = z.infer<typeof policySchema>;
