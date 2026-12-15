import { z } from "zod";
import { unsafeEvidence } from "../product-evidence.ts";
import { sameScope, scopeSchema, type Scope } from "./authorisation.ts";
import { scopedCatalogue } from "./identification.ts";
import { productCode } from "./layout.ts";

const numbers = new Map(Object.entries({
  zero: "0", oh: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9",
  null: "0", eins: "1", zwei: "2", drei: "3", vier: "4", fünf: "5", sechs: "6", sieben: "7", acht: "8", neun: "9",
  ten: "10", twenty: "20", thirty: "30", forty: "40", fifty: "50", zehn: "10", zwanzig: "20", dreißig: "30", vierzig: "40", fünfzig: "50",
}));
const voiceSchema = scopeSchema.extend({
  ref: z.uuid(), observedAt: z.iso.datetime({ offset: true }), expiresAt: z.iso.datetime({ offset: true }),
  text: z.string().trim().min(1).max(2500), language: z.enum(["en", "de", "mixed"]), allowed: z.boolean(),
  current: z.boolean(), uncertain: z.boolean(),
});

export function interpretTranscript(scope: Scope, input: unknown, catalogue: readonly unknown[], now: number) {
  const parsed = voiceSchema.safeParse(input);
  const unavailable = { state: "unavailable" as const, candidate: null };
  const unclear = { state: "clarification" as const, candidate: null };
  if (!Number.isFinite(now) || !parsed.success || !sameScope(parsed.data, scope) || !parsed.data.allowed || !parsed.data.current ||
    Date.parse(parsed.data.observedAt) > now || Date.parse(parsed.data.expiresAt) <= now || unsafeEvidence(parsed.data.text))
    return unavailable;
  const { text, uncertain } = parsed.data;
  if (uncertain) return unclear;
  const mentioned = /\b(?:model|modell|typ|type|sku|artikelnummer)\s+([\p{L}\d._/-]+(?:\s+[\p{L}\d._/-]+){0,7})/giu;
  const mentions = [...text.matchAll(mentioned)];
  if (mentions.length !== 1) return unclear;
  const match = mentions[0];
  const words = match[1].split(/\s+/u);
  let token = words[0];
  let consumed = 1;
  if (!/\d/u.test(token)) {
    if (!/^[a-z]{1,4}$/iu.test(token)) return unclear;
    if (token.length === 1 && /^[a-z]$/iu.test(words[consumed] ?? "")) token += words[consumed++];
    const start = consumed;
    while (numbers.has(words[consumed]?.toLowerCase())) token += numbers.get(words[consumed++].toLowerCase());
    if (consumed === start || /^(?:or|oder)$/iu.test(words[consumed] ?? "")) return unclear;
    if (/^[a-z]$/iu.test(words[consumed] ?? "")) token += words[consumed++];
  }
  if (!productCode.test(token) || !/\d/u.test(token)) return unclear;
  const codes = [...new Set(scopedCatalogue(scope, catalogue).filter((record) =>
    record.caseSensitive ? record.identity === token : record.identity.toUpperCase() === token.toUpperCase()).map(({ identity }) => identity))];
  if (codes.length !== 1) return unclear;
  const offset = match.index + match[0].length - match[1].length;
  const spelling = match[1].match(new RegExp(`^\\S+(?:\\s+\\S+){${consumed - 1}}`, "u"))![0];
  return { state: "resolved" as const, candidate: codes[0], transcript: text,
    question: text.slice(0, offset) + codes[0] + text.slice(offset + spelling.length) };
}
