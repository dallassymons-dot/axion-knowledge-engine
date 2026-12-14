import type { Excerpt } from "./broker.ts";
import { convert, decimal, divide, equal, format, multiply, subtract, type Decimal } from "./decimal.ts";
import { exactProductEvidence, extractFacts, matchesProduct, ownsProduct, scopedFact, unsafeEvidence, type Fact } from "./product-evidence.ts";
import { attributesIn, fold, identifiers, understand, type Query } from "./query.ts";

export type Quote = { passageId: string; quote: string };
export type Calculation = {
  method: "total" | "difference" | "percentage" | "conversion";
  operands: Fact[];
  quantity?: number;
  value: string;
  unit: string;
};
export type Assessment = {
  state: "source_backed" | "partially_answered" | "conflicting_information" | "unable_to_verify";
  missing: string[];
  facts: Fact[];
  quotes: Quote[];
  calculation?: Calculation;
  clarification?: string;
  candidates: Excerpt[];
  query: Query;
};
const maxQuotes = 5;

function sameValue(a: Fact, b: Fact): boolean | undefined {
  if (!a.amount || !b.amount) {
    if (a.attribute === "warranty" || a.attribute === "maintenance") {
      const left = duration(a.value);
      const right = duration(b.value);
      if (left && right) return left.unit === right.unit ? equal(left.amount, right.amount) : undefined;
    }
    return fold(a.value) === fold(b.value);
  }
  const right = b.unit && a.unit ? convert(b.amount, b.unit, a.unit) : a.unit === b.unit ? b.amount : undefined;
  if (!right) return;
  if (!equal(a.amount, right) || Boolean(a.rangeEnd) !== Boolean(b.rangeEnd)) return false;
  if (!a.rangeEnd || !b.rangeEnd) return true;
  const endpoint = a.unit && b.unit ? convert(b.rangeEnd, b.unit, a.unit) : b.rangeEnd;
  return endpoint ? equal(a.rangeEnd, endpoint) : undefined;
}

function duration(value: string) {
  const parsed = /^(\d{1,6})\s+(months?|years?|weeks?|days?|monat(?:e|en)?|jahr(?:e|en)?|woche[n]?|tag(?:e|en)?)$/iu.exec(value);
  if (!parsed) return;
  const amount = BigInt(parsed[1]);
  const unit = fold(parsed[2]);
  if (/^(year|jahr)/u.test(unit)) return { amount: { n: amount * 12n, d: 1n }, unit: "month" };
  if (/^(week|woche)/u.test(unit)) return { amount: { n: amount * 7n, d: 1n }, unit: "day" };
  return { amount: { n: amount, d: 1n }, unit: /^(month|monat)/u.test(unit) ? "month" : "day" };
}

function grouped(facts: Fact[]) {
  const groups = new Map<string, Fact[]>();
  for (const fact of facts) {
    const key = JSON.stringify([fact.caseSensitive ? fact.product : fold(fact.product), fact.attribute,
      fact.currency, fact.bound, fact.scope, fact.attribute === "accessory" && !/\b(?:not|kein\w*|incompatible|unvereinbar)\b/iu.test(fact.value) ? fold(fact.value) : ""]);
    const group = groups.get(key);
    if (group) group.push(fact);
    else groups.set(key, [fact]);
  }
  return [...groups.values()];
}

function conflictIn(facts: Fact[]) {
  const accessory = facts.find((fact) => fact.attribute === "accessory" && /\b(?:not|kein\w*|incompatible|unvereinbar)\b/iu.test(fact.value));
  if (accessory) {
    const denied = identifiers(accessory.value).map(fold);
    const positive = facts.find((fact) => fact !== accessory && fact.attribute === "accessory" &&
      fold(fact.product) === fold(accessory.product) && fact.scope === accessory.scope &&
      !/\b(?:not|kein\w*|incompatible|unvereinbar)\b/iu.test(fact.value) && identifiers(fact.value).map(fold).some((code) => denied.includes(code)));
    if (positive) return [accessory, positive];
  }
  for (const group of grouped(facts)) {
    for (const [index, reference] of group.entries()) {
      const other = group.slice(index + 1).find((fact) => sameValue(reference, fact) === false);
      if (other) return [reference, other];
    }
  }
  return [];
}

const usefulTerms = (text: string) =>
  new Set((fold(text).match(/[\p{L}\p{N}-]+/gu) ?? []).filter((term) => term.length >= 4));
function rank(query: Query, candidates: Excerpt[], facts: Fact[]) {
  const terms = usefulTerms(query.original);
  const supported = new Set(facts.map(({ source }) => source.passageId));
  const rankKeys = (passage: Excerpt) => {
    const words = usefulTerms(passage.excerpt);
    return [Number(supported.has(passage.passageId)),
      attributesIn(passage.excerpt).filter((name) => query.wanted.includes(name)).length,
      [...terms].filter((term) => words.has(term)).length,
      Number(passage.metadata?.authority === "approved")];
  };
  const keys = new Map(candidates.map((candidate) => [candidate.passageId, rankKeys(candidate)]));
  return candidates.toSorted((a, b) => {
    const [aFact, aAttribute, aWords, aAuthority] = keys.get(a.passageId)!;
    const [bFact, bAttribute, bWords, bAuthority] = keys.get(b.passageId)!;
    return bFact - aFact || bAttribute - aAttribute || bWords - aWords || bAuthority - aAuthority;
  });
}

function calculate(query: Query, facts: Fact[]): Calculation | undefined {
  const method = query.calculation;
  if (!method || query.wanted.length !== 1) return;
  const operands = query.products.map((product) => facts.filter((fact) => matchesProduct(product, fact)));
  // Distinct currencies, effective dates, conditions and ranges require clarification.
  if (operands.some((choices) => choices.length !== 1)) return;
  const [first, second] = operands.map(([fact]) => fact);
  if (!first?.amount || first.rangeEnd) return;
  if (method === "total") {
    const quantity = query.quantity;
    const fixed = first.currency === "CHF" || first.currency === "EUR" || first.currency === "USD" || first.currency === "GBP";
    if (operands.length !== 1 || first.attribute !== "price" || !fixed || !quantity || quantity > 100000 ||
      Object.keys(first.conditions).some((label) => !["tax", "vat", "as of", "effective", "gültig ab"].includes(label))) return;
    const amount = multiply(first.amount, { n: BigInt(quantity), d: 1n });
    // A document may explicitly quote sub-cent unit prices. Round only the total.
    return { method, operands: [first], quantity, value: format(amount, 2, true), unit: first.currency! };
  }
  const unit = first.unit;
  if (!unit) return;
  let amount: Decimal;
  if (method === "conversion") {
    if (operands.length !== 1 || !query.targetUnit) return;
    const converted = convert(first.amount, unit, query.targetUnit);
    if (!converted) return;
    return { method, operands: [first], value: format(converted), unit: query.targetUnit };
  }
  if (operands.length !== 2 || !second?.amount || !second.unit || second.rangeEnd || first.scope !== second.scope ||
    fold(first.product) === fold(second.product) || first.bound !== second.bound) return;
  const right = convert(second.amount, second.unit, unit);
  if (!right) return;
  amount = subtract(right, first.amount);
  if (method === "difference") {
    const magnitude = amount.n < 0n ? { ...amount, n: -amount.n } : amount;
    return { method, operands: [first, second], value: format(magnitude), unit };
  }
  const hundred = decimal("100")!;
  if (first.amount.n <= 0n || unit === "°c" || unit === "°f" || !/\b(?:from|von)\b.+\b(?:to|zu|auf)\b/iu.test(query.text)) return;
  return { method, operands: [first, second], value: format(multiply(divide(amount, first.amount), hundred)), unit: "%" };
}

const quoteKey = ({ passageId, quote }: Quote) => JSON.stringify([passageId, quote]);
function quotesOf(facts: Fact[]): Quote[] {
  return [...new Map(facts.map(({ source, quote }) => {
    const item = { passageId: source.passageId, quote };
    return [quoteKey(item), item] as const;
  })).values()].slice(0, maxQuotes);
}

export function assess(question: string | Query, passages: Excerpt[]): Assessment {
  const query = typeof question === "string" ? understand(question) : question;
  const scoped = exactProductEvidence(query.original, passages);
  const extracted = scoped.flatMap(extractFacts);
  const direct = new Set(query.products.filter((reference) => extracted.some((fact) => ownsProduct(reference, fact))));
  const ambiguous = query.products.find((reference) => {
    return !direct.has(reference) && new Set(extracted.filter((fact) => matchesProduct(reference, fact))
      .map((fact) => fact.caseSensitive ? fact.product : fold(fact.product))).size > 1;
  });
  if (ambiguous) {
    return { query, candidates: [], state: "unable_to_verify", missing: [`exact product for alias ${ambiguous}`], facts: [], quotes: [],
      clarification: query.language === "de" ? "Welche genaue Modellnummer meinen Sie?" : "Which exact model number do you mean?" };
  }
  const available = extracted.filter((fact) => scopedFact(query, fact) && query.products.some((reference) =>
    direct.has(reference) ? ownsProduct(reference, fact) : matchesProduct(reference, fact)));
  const relevant = available.filter((fact) => {
    const condition = fact.conditions.condition ?? fact.conditions.bedingung ?? fact.conditions["operating mode"];
    if (!condition) {
      return !available.some((other) => {
        const otherCondition = other.conditions.condition ?? other.conditions.bedingung ?? other.conditions["operating mode"];
        return other.attribute === fact.attribute && fold(other.product) === fold(fact.product) &&
          otherCondition && query.text.includes(fold(otherCondition));
      });
    }
    // Preserve qualifiers even without an explicit condition in the question. Do not conflate them.
    return !available.some((other) => {
      const explicit = other.conditions.condition ?? other.conditions.bedingung ?? other.conditions["operating mode"];
      return explicit && explicit !== condition && other.attribute === fact.attribute &&
        fold(other.product) === fold(fact.product) && query.text.includes(fold(explicit));
    });
  });
  const facts = grouped(relevant).map(([fact]) => fact);
  const candidates = rank(query, scoped, relevant);
  const noContext = query.followUp || (!query.products.length && (query.family ||
    (query.wanted.length > 0 && !query.wanted.includes("procedure") && /\b(?:diameter|einlassdurchmesser|voltage|spannung)\b/iu.test(query.original))));
  if (noContext) {
    return { query, candidates: [], state: "unable_to_verify", missing: [query.followUp ? "conversation context" : "exact product"],
      facts: [], quotes: [],
      clarification: query.language === "de" ? "Auf welches Modell oder welche Angabe beziehen Sie sich?" : "Which model or earlier detail are you referring to?" };
  }
  const conflict = conflictIn(relevant);
  if (conflict.length) {
    return { query, candidates, state: "conflicting_information",
      missing: [`resolve ${conflict[0].attribute} for ${conflict[0].product}`], facts: conflict, quotes: quotesOf(conflict) };
  }
  const missing = query.products.length ? query.products.flatMap((product) => query.wanted
    .filter((attribute) => !facts.some((fact) => fact.attribute === attribute && (matchesProduct(product, fact) ||
      (attribute === "accessory" && identifiers(fact.value).map(fold).includes(fold(product))))))
    .map((attribute) => `${product} ${attribute}`)) : [...query.wanted];
  const calculation = !missing.length ? calculate(query, facts) : undefined;
  if (query.calculation && !calculation) missing.push("comparable source inputs");
  if (query.comparator && query.products.length < 2) missing.push("second product");
  return { query, candidates, facts, missing, calculation, quotes: quotesOf(facts),
    state: facts.length ? (missing.length ? "partially_answered" : "source_backed") : "unable_to_verify" };
}

function quoteSegments(excerpt: string) {
  // Keep the entire line whenever it contains a qualification, negation, table or condition.
  return excerpt.split(/\n+/u).map((line) => line.trim()).filter(Boolean);
}

export function validateProposals(assessment: Assessment, proposals: Quote[]) {
  const { candidates, query } = assessment;
  const result: Quote[] = [];
  if (query.scope || query.followUp || query.family) return result;
  for (const proposal of proposals) {
    const passage = candidates.find(({ passageId }) => passageId === proposal.passageId);
    if (!passage || unsafeEvidence(passage.excerpt)) continue;
    const line = quoteSegments(passage.excerpt).find((segment) => segment === proposal.quote);
    if (!line) {
      // Accept a complete standalone sentence only if the line has no scope/condition that could be lost.
      const standalone = quoteSegments(passage.excerpt).some((segment) =>
        !/\||\b(?:not|unless|except|only|minimum|maximum|condition|if|kein\w*|nur|außer|wenn)\b/iu.test(segment) &&
        segment.split(/(?<=[.!?])\s+/u).some((sentence) => sentence.trim() === proposal.quote));
      if (!standalone) continue;
    }
    if (/^Sheet .* · Row \d+ · /u.test(proposal.quote)) continue;
    const codes = [...new Set(identifiers(proposal.quote).map(fold))];
    if (query.products.length && !query.products.some((product) => codes.includes(fold(product)))) continue;
    if (query.products.length === 1 && codes.length > 1 && !query.wanted.includes("accessory")) continue;
    const attributes = attributesIn(proposal.quote);
    if (query.wanted.length && !query.wanted.some((name) => attributes.includes(name))) {
      // A procedure can supply an action without repeating the word "procedure".
      if (!query.wanted.includes("procedure") || !/\b(?:cleaning|clean|installation|install|maintenance|wartung|reinigung|montage)\b/iu.test(proposal.quote)) continue;
    }
    if (!query.wanted.length && query.products.length) {
      const words = usefulTerms(proposal.quote);
      const products = query.products.map(fold);
      if (![...usefulTerms(query.original)].some((term) => words.has(term) && !products.includes(term) &&
        !["what", "which", "when", "where", "does", "with", "about", "this", "that"].includes(term))) continue;
    }
    result.push(proposal);
  }
  return result;
}

export function selectQuotes(assessment: Assessment, proposals: Quote[]) {
  const additional = validateProposals(assessment, proposals).slice(0, maxQuotes - assessment.quotes.length);
  return [...new Map([...additional, ...assessment.quotes]
    .map((proposal) => [quoteKey(proposal), proposal] as const)).values()].slice(0, maxQuotes);
}
