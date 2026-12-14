import { parseBrokerV2Request, type AnswerDetails } from "./broker-v2.ts";
import type { Assessment } from "./reasoning.ts";
import { sourceFields, type Fact } from "./product-evidence.ts";
import { brokerAttribute } from "./query.ts";
import { convert, decimal, divide, equal, format, multiply, subtract } from "./decimal.ts";

type Claim = AnswerDetails["claims"][number];
type Calculation = AnswerDetails["calculations"][number];
const known = new Set("inlet weight voltage power capacity airflow pressure temperature price warranty accessory maintenance".split(" "));
const owners = new Set(["product code", "sku", "artikelnummer", "model"]);
const reserved = new Set([...owners, "currency", "währung", "alias"]);

function claimFrom(fact: Fact, id: string): Claim | undefined {
  const line = fact.quote.replace(/^Sheet [^·]{1,120} · Row [1-9][0-9]{0,6} · /u, "");
  if (!/^(?:product code|sku|artikelnummer|model):/iu.test(line) ||
    !fact.source.excerpt.split(/\r?\n/u).some((row) => row.trim() === fact.quote)) return;
  const fields = sourceFields(fact.quote);
  if (fields.size !== line.split("|").length || [...fields.keys()].filter((label) => owners.has(label)).length !== 1) return;
  const label = fact.label;
  if (fields.get(label) !== fact.value) return;
  const attribute = brokerAttribute(label);
  if ([...fields.keys()].filter((key) => brokerAttribute(key) === attribute).length !== 1) return;
  const qualifiers = Object.fromEntries([...fields].filter(([key]) =>
    brokerAttribute(key) !== attribute && !reserved.has(key) && !known.has(brokerAttribute(key))));
  const currencyColumn = fields.get("currency") ?? fields.get("währung");
  const currency = fact.currency ?? null;
  if (currencyColumn && currencyColumn.toUpperCase() !== currency) return;
  const suffix = fact.unit ?? (currency && !currencyColumn ? currency : undefined);
  let value = fact.value;
  let unit: string | null = null;
  if (suffix) {
    const tail = fact.value.match(/ ([^ ]+)$/u);
    if (!tail || tail[1].toLowerCase() !== suffix.toLowerCase() || (!fact.unit && tail[1] !== currency)) return;
    value = fact.value.slice(0, -tail[0].length);
    if (fact.unit) unit = tail[1];
  }
  const { passageId, documentId, versionId, pageNumber } = fact.source;
  return { id, product: fact.product, attribute, value, unit, currency, qualifiers,
    evidence: [{ passageId, documentId, versionId, pageNumber, quote: fact.quote }] };
}

const supportedUnits = new Set(["mm", "cm", "m", "mg", "g", "kg", "mL", "L", "mV", "V", "W", "kW"]);
const unitSpelling: Record<string, string> = { ml: "mL", l: "L", mv: "mV", v: "V", w: "W", kw: "kW" };
const taxLabels = new Set(["tax", "vat", "mwst"]);
const taxValues = new Set(["included", "excluded", "incl", "excl"]);
const priceQualifiers = new Set([...taxLabels, "as of", "effective", "gültig ab"]);
const sameQualifiers = (a: Claim, b: Claim) => Object.keys(a.qualifiers).length === Object.keys(b.qualifiers).length &&
  Object.entries(a.qualifiers).every(([key, value]) => b.qualifiers[key] === value);
const wireDecimal = (value: string) => /^-?\d{1,12}(?:[.,]\d{1,8})?$/u.test(value) ? decimal(value) : undefined;

export function representCalculation(calculation: Assessment["calculation"], claimsByFact: ReadonlyMap<Fact, Claim>): Calculation | undefined {
  if (!calculation) return;
  const operands = calculation.operands.map((fact) => claimsByFact.get(fact));
  if (operands.some((claim) => !claim)) return;
  const [first, second] = operands as Claim[];
  const a = first && wireDecimal(first.value);
  if (!a) return;
  const method = calculation.method;
  const operandClaimIds = (operands as Claim[]).map(({ id }) => id);
  const quantity = calculation.quantity ?? null;
  if (method === "total") {
    const taxes = Object.entries(first.qualifiers).filter(([key]) => taxLabels.has(key));
    if (operands.length !== 1 || first.attribute !== "price" || a.n < 0n || !first.currency ||
      !quantity || !Number.isSafeInteger(quantity) || quantity > 100000 ||
      taxes.length !== 1 || !taxValues.has(taxes[0][1].toLowerCase()) ||
      Object.keys(first.qualifiers).some((key) => !priceQualifiers.has(key))) return;
    const amount = multiply(a, { n: BigInt(quantity), d: 1n });
    const places = Math.max(2, first.value.split(/[.,]/u)[1]?.length ?? 0);
    return { method, operandClaimIds, quantity, result: format(amount, places, true), unit: first.currency };
  }
  if (method === "conversion") {
    const unit = unitSpelling[calculation.unit] ?? calculation.unit;
    if (operands.length !== 1 || first.currency || !first.unit || !supportedUnits.has(first.unit) || !supportedUnits.has(unit)) return;
    const amount = convert(a, first.unit.toLowerCase(), unit.toLowerCase());
    if (!amount) return;
    return { method, operandClaimIds, quantity: null, result: format(amount, 12), unit };
  }
  const b = second && wireDecimal(second.value);
  const unit = first.currency ?? first.unit;
  if (operands.length !== 2 || !b || !unit || first.unit !== second.unit || first.currency !== second.currency ||
    first.attribute !== second.attribute || !sameQualifiers(first, second)) return;
  const delta = subtract(b, a);
  if (method === "difference") {
    const distance = { ...delta, n: delta.n < 0n ? -delta.n : delta.n };
    return { method, operandClaimIds, quantity: null, result: format(distance, 12), unit };
  }
  if (a.n <= 0n) return;
  return { method, operandClaimIds, quantity: null, result: format(divide(multiply(delta, { n: 100n, d: 1n }), a), 6), unit: "%" };
}

function brokerConflict(claims: Claim[]) {
  return claims.some((a, index) => claims.slice(index + 1).some((b) => {
    if (a.product.toLowerCase() !== b.product.toLowerCase() || a.attribute !== b.attribute ||
      a.unit !== b.unit || a.currency !== b.currency || !sameQualifiers(a, b) ||
      a.evidence[0].documentId === b.evidence[0].documentId) return false;
    const left = wireDecimal(a.value);
    const right = wireDecimal(b.value);
    return left && right ? !equal(left, right) : a.value.toLowerCase() !== b.value.toLowerCase();
  }));
}

export function structuredAnswer(conversationId: string, assessment: Assessment, publicQuotes: readonly string[]) {
  const claimsByFact = new Map<Fact, Claim>();
  for (const fact of assessment.facts) {
    const claim = claimFrom(fact, `claim-${claimsByFact.size + 1}`);
    if (!claim) return; // Legacy literal persistence retains safe prose and unsupported labelled formats.
    claimsByFact.set(fact, claim);
  }
  const claims = [...claimsByFact.values()];
  const references = claims.flatMap(({ evidence }) => evidence);
  if (publicQuotes.some((line) => !references.some(({ quote }) => line === quote))) return;
  if (brokerConflict(claims) !== (assessment.state === "conflicting_information")) return;
  const calculation = representCalculation(assessment.calculation, claimsByFact);
  const missing: AnswerDetails["missing"] = assessment.state === "conflicting_information" ? [] :
    assessment.missing.map((gap) => {
      const product = assessment.query.products.find((model) => gap.startsWith(model + " ")) ?? null;
      const reason = assessment.query.followUp ? "missing_context" :
        /^(?:exact|second) product/u.test(gap) ? "ambiguous_product" :
        gap === "comparable source inputs" ? "incompatible_inputs" : "missing_evidence";
      return { product, attribute: product ? gap.slice(product.length + 1) : gap, reason };
    });
  if (assessment.query.calculation && !calculation && !missing.some(({ reason }) => reason === "incompatible_inputs"))
    missing.push({ product: null, attribute: "calculation inputs", reason: "incompatible_inputs" });
  const state = !claims.length ? "unable_to_verify" : assessment.state === "conflicting_information" ? assessment.state :
    missing.length ? "partially_answered" : "source_backed";
  const citations = [...new Map(references.map(({ quote: _quote, ...cite }) => [cite.passageId, cite])).values()];
  const answer = claims.length ? [...new Set(references.map(({ quote }) => quote))].join("\n\n") : null;
  try {
    return parseBrokerV2Request("save-answer-v2", { conversationId, state, answer, citations,
      details: { claims, calculations: calculation ? [calculation] : [], missing } });
  } catch {
    return undefined;
  }
}
