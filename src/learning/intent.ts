import { createHash } from "node:crypto";
import { fold, identifiers, understand } from "../query.ts";

export type Scope = {
  workspaceId: string;
  domain: "general" | "technical" | "financial" | "commercial";
  categoryId: string;
};
export type Intent = { products: string[]; attribute: string; qualifiers: string[] };
export const sameScope = (a: Scope, b: Scope) => a.workspaceId === b.workspaceId &&
  a.domain === b.domain && a.categoryId === b.categoryId;

const definitions: ReadonlyArray<readonly [string, RegExp]> = [
  ["product", /\b(?:which product is|product information|produktinformationen)\b/iu],
  ["weight", /\b(?:how heavy|wie schwer|wie viel wiegt|nettoge?wicht|versandgewicht|(?:net |packaged )?weight|gewicht)\b/iu],
  ["temperature", /\b(?:temperature(?: range)?|betriebstemperatur|lagertemperatur|temperaturbereich|temperatur)\b/iu],
  ["voltage", /\b(?:rated voltage|voltage|nennspannung|spannung)\b/iu],
  ["power", /\b(?:motor power|rated power|power|motorleistung|nennleistung|leistung)\b/iu],
  ["inlet", /\b(?:inlet diameter|inlet|einlassdurchmesser|einlass)\b/iu],
  ["capacity", /\b(?:tank capacity|capacity|tankvolumen|kapazität)\b/iu],
  ["airflow", /\b(?:airflow|air flow|luftstrom)\b/iu],
  ["pressure", /\b(?:pressure|druck)\b/iu],
  ["maintenance", /\b(?:maintenance interval|service interval|wartungsintervall|maintenance|wartung)\b/iu],
  ["warranty", /\b(?:warranty period|warranty|garantie|gewährleistung)\b/iu],
  ["price", /\b(?:unit price|price|stückpreis|preis|kostet)\b/iu],
  ["availability", /\b(?:in stock|stock|availability|lagerbestand|verfügbarkeit)\b/iu],
  ["accessory", /\b(?:compatible with|compatibility|compatible|fit|fits|kompatibel mit|kompatibel|passt|zubehör)\b/iu],
  ["procedure", /\b(?:cleaning procedure|reinigungsanleitung)\b/iu],
  ["procedure", /\b(?:procedure|anleitung|verfahren)\b/iu],
];
const modifiers: ReadonlyArray<readonly [string, RegExp]> = [
  ["packaged", /\b(?:packaged weight|versandgewicht)\b/u],
  ["net", /\b(?:net weight|nettogewicht)\b/u],
  ["operating", /\b(?:operating|betriebstemperatur)\b/u],
  ["storage", /\b(?:storage|lagertemperatur)\b/u],
  ["maximum", /\b(?:maximum|maximal(?:e|er|en)?)\b/u],
  ["minimum", /\b(?:minimum|minimal(?:e|er|en)?)\b/u],
  ["ch", /\b(?:swiss|switzerland|schweizer|schweiz)\b/u],
  ["de", /\b(?:german|germany|deutsche[rmns]?|deutschland)\b/u],
  ["current", /\b(?:now|current(?:ly)?|aktuell|jetzt)\b/u],
  ["cleaning", /\b(?:cleaning procedure|reinigungsanleitung)\b/u],
];
const glue = new Set("what is are how the of has have does do which for and von der die das des den dem hat ist was welche welcher welches welchen zu für und mit with by at a an".split(" "));
const preserve = new Set(["with", "mit", "at", "by"]);
const tokens = (value: string) => value.match(/[\p{L}\p{N}]+(?:[._/-][\p{L}\p{N}]+)*/gu) ?? [];

/** Deterministic only. Unknown condition words stay in the key instead of being paraphrased away. */
export function normaliseIntent(question: string, focus?: string): Intent | undefined {
  const query = understand(question);
  // German "Was ist das Nettogewicht von <SKU>?" names its subject explicitly.
  const explicitGermanQuestion = query.products.length > 0 && /^\s*(?:was|welch\w*|wie)\s/iu.test(question);
  if ((query.followUp && !explicitGermanQuestion) || query.family || query.products.length > 2) return;
  const matches = definitions.filter(([, pattern]) => pattern.test(question));
  const attributes = new Set(matches.map(([attribute]) => attribute));
  if (focus ? !attributes.has(focus) : attributes.size !== 1) return;
  const attribute = focus ?? matches[0][0];
  const products = [...new Set(identifiers(question))];
  if ((attribute !== "procedure" && !products.length) || (attribute === "accessory" && products.length !== 2)) return;
  if (attribute !== "accessory" && products.length > 1) return;
  const value = fold(question);
  const qualifiers = modifiers.flatMap(([label, marker]) => marker.test(value) ? [label] : []);
  let residue = matches.reduce((text, [, pattern]) => text.replace(pattern, " "), value);
  for (const [, marker] of modifiers) residue = residue.replace(marker, " ");
  const ids = new Set(products.map(fold));
  const remaining = tokens(residue).filter((token, index, all) => {
    if (ids.has(token)) return false;
    if (!glue.has(token)) return true;
    // Keep relation words when they introduce a material condition, e.g. "with battery".
    return preserve.has(token) && Boolean(all[index + 1]) && !ids.has(all[index + 1]);
  });
  return { products, attribute, qualifiers: [...new Set(qualifiers)].sort().concat(remaining) };
}

export function gapKey(scope: Scope, intent: Intent, kind: "question" | "correction", claimId?: string, answerRef?: string) {
  if (kind === "correction" && (!claimId || !answerRef)) return undefined;
  const fields = [scope.workspaceId, scope.domain, scope.categoryId, kind, intent.products, intent.attribute,
    intent.qualifiers, ...(kind === "correction" ? [answerRef, claimId] : [])];
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}
