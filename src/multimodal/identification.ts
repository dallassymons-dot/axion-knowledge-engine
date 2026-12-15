import { z } from "zod";
import { excerpt } from "../broker.ts";
import { unsafeEvidence, sourceFields, exactProductEvidence } from "../product-evidence.ts";
import { assess, selectQuotes } from "../reasoning.ts";
import { fold, identifiers, understand } from "../query.ts";
import { sameScope, scopeSchema, type Attachment, type Scope } from "./authorisation.ts";
import { modelLabel, productCode } from "./layout.ts";
import type { OcrPage } from "./ocr.ts";

const tags = z.array(z.string().trim().min(1).max(60)).max(8);
export const catalogueRecord = scopeSchema.extend({
  source: excerpt, allowed: z.boolean(), current: z.boolean(), features: tags.default([]),
});
export type CatalogueRecord = z.infer<typeof catalogueRecord>;
export const visionObservation = scopeSchema.extend({
  attachmentId: z.uuid(), versionId: z.uuid(), digest: z.string().regex(/^[a-f0-9]{64}$/u),
  method: z.literal("broker_vision"), provider: z.string().min(1).max(120), model: z.string().min(1).max(120),
  features: tags, observedAt: z.iso.datetime({ offset: true }),
});

export function authorisedVision(input: unknown, ref: Attachment, selection: ReturnType<typeof import("./authorisation.ts").selectProvider>, now: number) {
  const parsed = visionObservation.safeParse(input);
  if (!Number.isFinite(now) || !ref.allowed || !ref.current || ref.purpose !== "question" || ref.mime === "application/pdf" ||
    Date.parse(ref.expiresAt) <= now || !parsed.success || selection.status !== "authorized") return;
  const grant = selection.grant;
  if (grant.capability !== "vision" || !grant.allowed || !grant.consent || !grant.remainingCalls ||
    grant.allowedData !== "approved_attachment" || ref.bytes > grant.inputLimit || Date.parse(grant.expiresAt) <= now) return;
  const result = parsed.data;
  if (!sameScope(result, ref) || !sameScope(result, grant) || result.attachmentId !== ref.attachmentId ||
    result.versionId !== ref.versionId || result.digest !== ref.digest || result.provider !== grant.provider ||
    result.model !== grant.model || Date.parse(result.observedAt) > now ||
    Date.parse(result.observedAt) < Date.parse(ref.receivedAt) || result.features.some(unsafeEvidence)) return;
  return result;
}

function exactLabel(line: string) {
  const match = /^([^:]{1,28}):\s*(\S.*)$/u.exec(line.trim());
  return match && modelLabel.test(match[1].trim()) ? match[2].trim() : undefined;
}
const safeCode = (code: string) => productCode.test(code) && /[a-z]/iu.test(code) && /\d/u.test(code);
const ocrShape = (code: string) => fold(code).replace(/[o0]/gu, "0").replace(/[il1]/gu, "1").replace(/[s5]/gu, "5");
const codeMatches = (code: string, model: { identity: string; caseSensitive: boolean }) =>
  model.caseSensitive ? code === model.identity : fold(code) === fold(model.identity);

export function scopedCatalogue(scope: Scope, raw: readonly unknown[]) {
  if (raw.length > 60) return [];
  return raw.flatMap((value) => {
    const parsed = catalogueRecord.safeParse(value);
    if (!parsed.success) return [];
    const record = parsed.data;
    if (!sameScope(scope, record) || !record.allowed || !record.current || unsafeEvidence(record.source.excerpt)) return [];
    const labels = [...sourceFields(record.source.excerpt)].filter(([label]) => modelLabel.test(label));
    if (labels.length !== 1 || !safeCode(labels[0][1])) return [];
    return [{ ...record, identity: labels[0][1], caseSensitive: sourceFields(record.source.excerpt).get("case sensitive") === "yes" }];
  });
}

type Identity = { state: "identified"; identity: string; methods: Array<"label" | "label_and_features">; sources: CatalogueRecord["source"][] } |
  { state: "ambiguous" | "candidate" | "unidentified" | "invalid"; candidates: string[] };

export function identify(scope: Scope, records: readonly unknown[], observations: readonly { text: string; confidence: number }[],
  features: readonly string[] = []): Identity {
  if (observations.length > 180 || observations.some(({ text }) => text.length > 900) ||
    unsafeEvidence(observations.map(({ text }) => text).join(" ")) ||
    features.length > 8 || features.some(unsafeEvidence)) return { state: "invalid", candidates: [] };
  const catalogue = scopedCatalogue(scope, records);
  const explicit = new Set(observations.filter(({ confidence }) => confidence >= 80 && confidence <= 100)
    .map(({ text }) => exactLabel(text)).filter((code): code is string => !!code && safeCode(code)));
  const matching = catalogue.filter((model) => [...explicit].some((code) => codeMatches(code, model)));
  const candidates = [...new Set(matching.map(({ identity }) => identity))];
  if (explicit.size > 1 || candidates.length > 1) return { state: "ambiguous", candidates };
  if (candidates.length === 1) {
    const confusable = catalogue.filter(({ identity }) => identity !== candidates[0] && ocrShape(identity) === ocrShape(candidates[0]));
    if (confusable.length)
      return { state: "ambiguous", candidates: [...new Set([...candidates, ...confusable.map(({ identity }) => identity)])] };
    const corroborated = matching.some((model) => new Set(features.filter((feature) => model.features.some((tag) => fold(tag) === fold(feature))).map(fold)).size >= 2);
    return { state: "identified", identity: candidates[0], methods: [corroborated ? "label_and_features" : "label"],
      sources: matching.map(({ source }) => source) };
  }
  const plausible = [...new Set(catalogue.filter((model) => model.features.some((tag) => features.some((feature) => fold(tag) === fold(feature))))
    .map(({ identity }) => identity))];
  return { state: plausible.length > 1 ? "ambiguous" : plausible.length ? "candidate" : "unidentified", candidates: plausible };
}

export function assistPhoto(scope: Scope, question: string, records: readonly unknown[], ocr: OcrPage,
  vision?: z.infer<typeof visionObservation>) {
  const identification = identify(scope, records, ocr.status === "observed" ? ocr.lines : [], vision?.features);
  if (identification.state !== "identified") return { identification, state: "clarification" as const, facts: [], warnings: [] };
  const explicit = identifiers(question);
  if (unsafeEvidence(question) || explicit.some((code) => code !== identification.identity &&
    exactProductEvidence(code, identification.sources).length === 0))
    return { identification, state: "clarification" as const, facts: [], warnings: [] };
  const query = understand(`${question} ${identification.identity}`);
  const sources = identification.sources;
  const warnings = sources.flatMap(({ passageId, excerpt }) => excerpt.split(/[\n|]/u)
    .filter((part) => /\b(?:warning|danger|caution|warnung|gefahr|achtung)\b/iu.test(part))
    .map((quote) => ({ passageId, quote: quote.trim() })));
  if (query.wanted.length === 0 || /\b(?:fault|faulty|failure|diagnos\w*|broken|safe|störung|defekt|sicher)\b/iu.test(question))
    return { identification, state: "identified" as const, facts: [], warnings };
  const assessment = assess({ ...query, followUp: false }, sources);
  return { identification, state: assessment.state, facts: selectQuotes(assessment, []), warnings };
}
