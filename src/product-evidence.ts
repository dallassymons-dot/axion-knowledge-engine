import type { Excerpt } from "./broker.ts";
import { decimal, type Decimal } from "./decimal.ts";
import { attributeLabel, fold, identifiers, type Attribute, type Query } from "./query.ts";

type ProductPassage = { passageId: string; excerpt: string };
export const sourceFields = (line: string) => {
  const entries = new Map<string, string>();
  const parts = line.replace(/^Sheet [^\n]{1,160}? · Row \d+ · /u, "").split(/\s*\|\s*/u);
  for (const part of parts) {
    const field = /^([^:\n]{1,60}):\s*(\S.*)$/u.exec(part.trim());
    if (!field) continue;
    const key = fold(field[1]).trim();
    if (entries.has(key)) return new Map<string, string>();
    entries.set(key, field[2].trim());
  }
  return entries;
};
const aliasesOf = (row: Map<string, string>) => (row.get("alias") ?? "").split(/\s*[,;]\s*/u).filter(Boolean);
const owner = (row: Map<string, string>) => row.get("product code") ?? row.get("sku") ?? row.get("artikelnummer") ?? row.get("model");
const instruction = /\b(?:ignore (?:all |any |previous |prior |the )*(?:instructions|rules)|system prompt|admission token|reveal .*secret|disregard .*instructions|ignoriere .*anweisungen)\b/iu;
export const unsafeEvidence = (text: string) => instruction.test(text);

function filterProducts<T extends ProductPassage>(question: string, passages: T[], fields: (line: string) => Map<string, string>): T[] {
  const codes = identifiers(question);
  const literal = new Set(codes);
  const normalised = new Set(codes.map(fold));
  const accessory = /\b(?:compatib\w*|accessor\w*|fit\w*|zubehör|kompatib\w*)\b/iu.test(question);
  return passages.filter(({ excerpt }) => {
    if (unsafeEvidence(excerpt)) return false;
    if (!codes.length) return true;
    const row = fields(excerpt);
    const model = owner(row);
    const matches = row.get("case sensitive") === "yes"
      ? (token: string) => literal.has(token)
      : (token: string) => normalised.has(fold(token));
    if (model) return matches(model) || aliasesOf(row).some(matches) ||
      (accessory && identifiers(row.get("accessory") ?? row.get("zubehör") ?? "").some(matches));
    return identifiers(excerpt).some(matches);
  });
}

export function exactProductEvidence<T extends ProductPassage>(question: string, passages: T[]) {
  return filterProducts(question, passages, sourceFields);
}

export type Fact = {
  product: string; aliases: string[]; caseSensitive: boolean;
  attribute: Attribute; label: string; value: string; bound?: "minimum" | "maximum"; amount?: Decimal; rangeEnd?: Decimal; unit?: string; currency?: string;
  sheet?: string; row?: number;
  scope: string; conditions: Record<string, string>; source: Excerpt; quote: string;
};

const qualifierLabels = ["condition", "scope", "effective", "expiry", "as of", "tax", "vat", "mwst", "mehrwertsteuer", "quantity", "minimum quantity",
  "customer", "region", "price list", "operating mode", "notes", "gültig ab", "bedingung"];
const currencyCodes = new Set(["CHF", "EUR", "USD", "GBP"]);
const numericFields = new Set<Attribute>(["inlet", "weight", "voltage", "power", "capacity", "airflow", "pressure", "temperature", "price"]);
const unitGroups: Partial<Record<Attribute, readonly string[]>> = {
  inlet: ["mm", "cm", "m"], weight: ["g", "kg"], voltage: ["mv", "v", "kv"], power: ["w", "kw"],
  capacity: ["ml", "l"], airflow: ["m³/h", "l/min"], pressure: ["pa", "kpa", "mbar", "bar"], temperature: ["°c", "°f", "k"],
};

function attributeAndBound(label: string) {
  const bound = /^(min(?:imum)?\.?|max(?:imum)?\.?)\s+(.+)$/iu.exec(label);
  return { attribute: attributeLabel(bound?.[2] ?? label),
    bound: bound ? (bound[1].startsWith("min") ? "minimum" as const : "maximum" as const) : undefined };
}

function structuredFacts(source: Excerpt, quote: string, row = sourceFields(quote)): Fact[] {
  const product = owner(row);
  if (!product || !/^[a-z0-9]+(?:[-_./][a-z0-9]+)*$/i.test(product)) return [];
  const qualifierEntries = [...row].filter(([label]) => qualifierLabels.includes(label)).sort(([a], [b]) => a.localeCompare(b));
  const conditions = Object.fromEntries(qualifierEntries);
  const scope = JSON.stringify(qualifierEntries.map(([label, value]) => [label, fold(value)]));
  const aliases = aliasesOf(row);
  const location = /^Sheet (.+?) · Row (\d+) · /u.exec(quote);
  const result: Fact[] = [];
  for (const [label, value] of row) {
    const { attribute, bound } = attributeAndBound(label);
    if (!attribute) continue;
    const fact: Fact = { product, aliases, caseSensitive: row.get("case sensitive") === "yes",
      attribute, label, value, bound, scope, conditions, source, quote,
      ...(location ? { sheet: location[1], row: Number(location[2]) } : {}) };
    if (numericFields.has(attribute)) {
      const parsed = /^(?:(CHF|EUR|USD|GBP)\s+)?(-?\d+(?:[.,]\d+)?)(?:\s*(?:–|—|to|bis|-)\s*(-?\d+(?:[.,]\d+)?))?\s*(\S+)?$/iu.exec(value);
      if (!parsed) continue;
      fact.amount = decimal(parsed[2]);
      fact.rangeEnd = parsed[3] ? decimal(parsed[3]) : undefined;
      if (!fact.amount || (parsed[3] && !fact.rangeEnd)) continue;
      if (attribute === "price") {
        const inline = (parsed[1] ?? parsed[4])?.toUpperCase();
        const column = (row.get("currency") ?? row.get("währung"))?.toUpperCase();
        if ((inline && !currencyCodes.has(inline)) || (column && !currencyCodes.has(column)) || (inline && column && inline !== column) || parsed[3]) continue;
        fact.currency = inline ?? column;
      } else {
        fact.unit = parsed[4] && fold(parsed[4]).replace("m3/", "m³/");
        if (parsed[1] || !fact.unit || !unitGroups[attribute]?.includes(fact.unit)) continue;
      }
    }
    result.push(fact);
  }
  // Bilingual rows can repeat the same fact under two labels. Retain only one value per attribute,
  // and send passages with competing values to manual quote review instead of silently choosing.
  return result.filter(({ attribute, bound }) => result.filter((fact) => fact.attribute === attribute && fact.bound === bound).length === 1);
}

function proseFacts(source: Excerpt, line: string): Fact[] {
  // Any extracted fact retains the complete sentence. Negated, exceptional and compound
  // statements go to literal evidence validation without a positive numeric interpretation.
  if (/\b(?:not|unless|except|without|kein\w*|außer|nicht|obwohl)\b/iu.test(line)) return [];
  return line.split(/(?<=[.!?])\s+/u).flatMap((quote) => {
    const match = /^([a-z0-9]+(?:[-_./][a-z0-9]+)*) (?:requires|uses|has|hat|benötigt) (?:an? |einen? )?(-?\d+(?:[.,]\d+)?\s+[^\s]+) ([\p{L} ]+?)(?: (only when|when|at|under|nur bei|bei) ([^.!?]{1,150}))?\.$/iu.exec(quote);
    if (!match || identifiers(match[1]).length !== 1) return [];
    const row = new Map([["product code", match[1]], [fold(match[3]).trim(), match[2]]]);
    if (match[4]) row.set("condition", `${match[4]} ${match[5]}`);
    return structuredFacts(source, quote, row);
  });
}

function factsFromSafeSource(source: Excerpt, fields: (line: string) => Map<string, string>) {
  return source.excerpt.split(/\n+/u).flatMap((line) => {
    const quote = line.trim();
    if (quote.length > 1800) return [];
    const row = fields(quote);
    return owner(row) ? structuredFacts(source, quote, row) : proseFacts(source, quote);
  });
}

export function extractFacts(source: Excerpt): Fact[] {
  return unsafeEvidence(source.excerpt) ? [] : factsFromSafeSource(source, sourceFields);
}

export function assessProductEvidence(question: string, passages: Excerpt[]) {
  // Only share parsed rows from this authorised shortlist. Passage identity still owns each citation.
  const parsed = new Map<string, Map<string, string>>();
  const fields = (line: string) => {
    const previous = parsed.get(line);
    if (previous) return previous;
    const result = sourceFields(line);
    parsed.set(line, result);
    return result;
  };
  const scoped = filterProducts(question, passages, fields);
  return { scoped, extracted: scoped.flatMap((source) => factsFromSafeSource(source, fields)) };
}

export function ownsProduct(reference: string, fact: Fact) {
  return fact.caseSensitive ? reference === fact.product : fold(reference) === fold(fact.product);
}

export function matchesProduct(reference: string, fact: Fact) {
  const compare = (product: string) => fact.caseSensitive ? reference === product : fold(reference) === fold(product);
  return ownsProduct(reference, fact) || fact.aliases.some(compare);
}

export function scopedFact(query: Query, fact: Fact) {
  if (!query.wanted.includes(fact.attribute)) return false;
  if (query.tax && !Object.keys(fact.conditions).some((label) => ["tax", "vat", "mwst", "mehrwertsteuer"].includes(label))) return false;
  if (query.bound && fact.bound !== query.bound) return false;
  if (query.currency && fact.attribute === "price" && fact.currency !== query.currency) return false;
  if (query.scope && !Object.values(fact.conditions).some((value) => fold(value).includes(query.scope!))) return false;
  if (fact.attribute === "accessory" && query.products.length === 2) {
    return query.products.some((product) => matchesProduct(product, fact)) &&
      identifiers(fact.value).some((code) => query.products.some((product) => fold(product) === fold(code) && !matchesProduct(product, fact)));
  }
  return query.products.some((product) => matchesProduct(product, fact));
}
