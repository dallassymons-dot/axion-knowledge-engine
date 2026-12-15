import { z } from "zod";
import { isIP } from "node:net";
import { unsafeEvidence } from "../product-evidence.ts";
import { sameScope, scopeSchema, type Scope } from "./authorisation.ts";
import { productCode } from "./layout.ts";

const authority = z.enum(["manufacturer", "standards_body", "authorised_supplier"]);
const permittedHost = z.strictObject({
  host: z.string().regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u).max(120), authority,
});
export const researchGrantSchema = scopeSchema.extend({
  grantId: z.uuid(), allowed: z.boolean(), consent: z.boolean(), expiresAt: z.iso.datetime({ offset: true }),
  publicProductCode: z.string().max(80).regex(productCode),
  hosts: z.array(permittedHost).min(1).max(8),
});
export const researchEvidenceSchema = scopeSchema.extend({
  grantId: z.uuid(), ref: z.uuid(), foundBy: z.literal("authorised_hub_research"), allowed: z.boolean(),
  url: z.string().max(1000), fetchedUrl: z.string().max(1000), redirected: z.literal(false),
  title: z.string().trim().min(1).max(160), excerpt: z.string().trim().min(1).max(1000),
  productCode: z.string().max(80).regex(productCode), authority,
  publishedAt: z.iso.date().optional(), retrievedAt: z.iso.datetime({ offset: true }),
});

function checkedUrl(raw: string) {
  // URLs are evidence labels only. The engine never requests them.
  if (!/^https:\/\/[a-z0-9.-]+\/(?:[a-zA-Z0-9._~/-]*)$/u.test(raw) || /(?:\/\.\.?)(?:\/|$)/u.test(raw) ||
    raw.slice(8).includes("//")) return;
  const url = new URL(raw);
  if (isIP(url.hostname) || url.hostname === "localhost" ||
    /\.(?:localhost|local|internal|lan|test|invalid|onion)$/u.test(url.hostname) ||
    url.hostname.endsWith(".") || url.href !== raw) return;
  return url;
}

export function prepareResearch(scope: Scope, grant: unknown, product: string, now: number) {
  const parsed = researchGrantSchema.safeParse(grant);
  if (!Number.isFinite(now) || !parsed.success || !sameScope(parsed.data, scope) || !parsed.data.allowed ||
    !parsed.data.consent || Date.parse(parsed.data.expiresAt) <= now || product !== parsed.data.publicProductCode) return;
  return { grantId: parsed.data.grantId, publicProductCode: product, purpose: "official_product_documentation" as const, limit: 3 as const };
}

export function validateResearch(scope: Scope, grant: unknown, product: string, input: unknown, now: number) {
  const request = prepareResearch(scope, grant, product, now);
  const parsed = researchEvidenceSchema.safeParse(input);
  if (!request || !parsed.success) return;
  const row = parsed.data;
  if (!sameScope(row, scope) || !row.allowed || row.grantId !== request.grantId || row.productCode !== product ||
    row.url !== row.fetchedUrl || Date.parse(row.retrievedAt) > now ||
    (row.publishedAt && Date.parse(row.publishedAt) > Date.parse(row.retrievedAt)) ||
    unsafeEvidence(row.excerpt + "\n" + row.title)) return;
  let url: URL | undefined;
  try { url = checkedUrl(row.url); } catch { return; }
  const hosts = researchGrantSchema.parse(grant).hosts.filter(({ host }) => host === url?.hostname);
  if (hosts.length !== 1 || hosts[0].authority !== row.authority) return;
  return { ...row, status: "external_observation" as const, limitation: "Requires independent company verification" };
}
