import { convert, decimal, equal, type Decimal } from "../decimal.ts";
import { extractFacts, type Fact } from "../product-evidence.ts";
import { attributeLabel, fold } from "../query.ts";
import type { Scope } from "./authorisation.ts";
import { scopedCatalogue } from "./identification.ts";
import { productCode } from "./layout.ts";
import type { readBusiness } from "../business/read.ts";

type Operator = ">=" | "<=" | ">" | "<" | "=";
type Constraint =
  { kind: "numeric"; field: string; op: Operator; amount: Decimal; unit: string } |
  { kind: "range"; field: "temperature"; min: Decimal; max: Decimal; unit: string } |
  { kind: "compatibility"; code: string } |
  { kind: "unsupported" };
type Verdict = "meets" | "fails" | "unknown";
type Reference = { passageId: string; documentId: string; versionId: string; pageNumber: number | null } |
  { recordRef: string; observedAt: string; retrievedAt: string };
type Check = { condition: string; verdict: Verdict; sources: Reference[] };

const symbols = new Map<string, Operator>([
  [">=", ">="], ["mindestens", ">="], ["at least", ">="], ["<=", "<="], ["höchstens", "<="],
  ["at most", "<="], [">", ">"], ["<", "<"], ["=", "="],
]);
const units = (unit: string) => fold(unit).replace("m3/", "m³/");
const compare = (a: Decimal, b: Decimal) => a.n * b.d - b.n * a.d;

function decode(text: string): Constraint {
  const accessory = /^(?:compatible(?: with)?|kompatibel(?: mit)?)\s+(\S+)$/iu.exec(text)?.[1];
  if (accessory && productCode.test(accessory) && /\d/u.test(accessory)) return { kind: "compatibility", code: accessory };
  const range = /^(?:temperature operating range|temperaturbereich)\s+(-?\d+(?:[.,]\d+)?)\s+(?:to|bis)\s+(-?\d+(?:[.,]\d+)?)\s+(°[cf]|k)$/iu.exec(text);
  if (range) {
    const min = decimal(range[1]), max = decimal(range[2]);
    if (min && max && compare(min, max) <= 0n) return { kind: "range", field: "temperature", min, max, unit: units(range[3]) };
  }
  const numeric = /^([\p{L} ]{1,60}?)\s*(>=|<=|=|<|>|mindestens|höchstens|at least|at most)\s*(-?\d+(?:[.,]\d+)?)\s*(\S+)$/iu.exec(text);
  if (numeric) {
    const rawField = fold(numeric[1].trim());
    const field = attributeLabel(rawField) ?? (["stock", "lagerbestand"].includes(rawField) ? "availability" : undefined);
    const amount = decimal(numeric[3]);
    const op = symbols.get(fold(numeric[2]));
    if (field && amount && op) return { kind: "numeric", field, op, amount, unit: units(numeric[4]) };
  }
  return { kind: "unsupported" };
}

function comparison(value: Decimal, op: Operator, target: Decimal): Verdict {
  const diff = compare(value, target);
  const satisfied = { ">": diff > 0n, ">=": diff >= 0n, "=": diff === 0n, "<=": diff <= 0n, "<": diff < 0n };
  return satisfied[op] ? "meets" : "fails";
}

function sourceRef({ source: { passageId, documentId, versionId, pageNumber } }: Fact) {
  return { passageId, documentId, versionId, pageNumber };
}

function evaluateTechnical(rule: Constraint, facts: Fact[]): Omit<Check, "condition"> {
  const unknown = { verdict: "unknown", sources: [] } as const;
  if (rule.kind === "unsupported") return { ...unknown, sources: [] };
  if (rule.kind === "compatibility") {
    const matching = facts.filter((fact) => fact.attribute === "accessory" && !Object.keys(fact.conditions).length &&
      fact.value.split(/\s*[,;]\s*/u).some((code) => fold(code) === fold(rule.code)));
    const other = facts.some((fact) => fact.attribute === "accessory" && !matching.includes(fact));
    return matching.length && !other ? { verdict: "meets", sources: matching.map(sourceRef) } : { ...unknown, sources: [] };
  }
  const matching = facts.filter((fact) => fact.attribute === rule.field);
  if (!matching.length || matching.some((fact) => !fact.unit || !fact.amount || fact.bound || Object.keys(fact.conditions).length))
    return { ...unknown, sources: matching.map(sourceRef) };
  const amounts = matching.flatMap((fact) => {
    const start = convert(fact.amount!, fact.unit!, rule.unit);
    const end = fact.rangeEnd && convert(fact.rangeEnd, fact.unit!, rule.unit);
    if (!start || (rule.kind === "range" ? !end || compare(start, end) > 0n : fact.rangeEnd)) return [];
    return [{ start, end }];
  });
  const first = amounts[0];
  if (!first || amounts.length !== matching.length || amounts.some(({ start, end }) =>
    !equal(start, first.start) || (end && first.end && !equal(end, first.end))))
    return { ...unknown, sources: matching.map(sourceRef) };
  const verdict = rule.kind === "range" ? compare(first.start, rule.min) <= 0n && compare(first.end!, rule.max) >= 0n ? "meets" : "fails" :
    comparison(first.start, rule.op, rule.amount);
  return { verdict, sources: matching.map(sourceRef) };
}

function evaluateStock(rule: Extract<Constraint, { kind: "numeric" }>, scope: Scope, identity: string,
  business?: Awaited<ReturnType<typeof readBusiness>>): Omit<Check, "condition"> {
  const rows = business?.replies.flatMap((reply) => reply.status === "accepted" && reply.meaning === "provider_record" &&
    reply.evidence.source === "erp" && reply.evidence.field === "available_stock" && reply.evidence.workspaceId === scope.workspaceId &&
    reply.evidence.accessRef === scope.requestId && reply.evidence.subject.id === identity &&
    !Object.keys(reply.evidence.qualifiers).length && reply.evidence.value.kind === "decimal" &&
    reply.evidence.value.unit === rule.unit ? [reply.evidence] : []) ?? [];
  if (rows.length !== 1 || rows[0].value.kind !== "decimal") return { verdict: "unknown", sources: [] };
  const { recordRef, observedAt, retrievedAt, value } = rows[0];
  return { verdict: comparison(decimal(value.amount)!, rule.op, rule.amount), sources: [{ recordRef, observedAt, retrievedAt }] };
}

function clauses(input: string) {
  const question = /^(?:which|welche?[rs]?)\s+(.+?)\s+(?:meets?|satisf(?:y|ies)|erfüllt)\s+(.+)\?$/iu.exec(input);
  if (!question) return input.split(";").map((part) => part.trim());
  const [, subject, requirements] = question;
  const parts = requirements.split(/;|,\s+(?:and\s+|und\s+)?|\s+(?:and|und)\s+(?=(?:operates?|is compatible|arbeitet|ist kompatibel|minimum|maximum)\b)/iu);
  const preconditions = [];
  if (/^(?:available|verfügbare[rs]?)\b/iu.test(subject)) preconditions.push("stock >= 1 units");
  const group = subject.replace(/^(?:available|verfügbare[rs]?)\s+/iu, "");
  if (!/^(?:products?|models?|produkte?|modelle?)$/iu.test(group)) preconditions.push(group);
  return [...preconditions, ...parts.map((part) => part.trim().replace(/^(?:a|an|eine[nr]?)\s+/iu, "")
    .replace(/^(minimum|maximum)\s+([\p{L} ]+)\s+requirement\s+of\s+/iu, (_, type: string, field: string) =>
      `${field.trim()} ${fold(type) === "minimum" ? ">=" : "<="} `)
    .replace(/^(?:operates? on|arbeitet mit)\s+/iu, "voltage = ")
    .replace(/^(?:is |ist )(?=compatible|kompatibel)/iu, ""))];
}

export function evaluateConstraints(scope: Scope, candidateRows: readonly unknown[], input: string,
  business?: Awaited<ReturnType<typeof readBusiness>>) {
  if (input.length > 1800) return [];
  const parts = clauses(input);
  if (!input.trim() || parts.length > 8) return [];
  const rules = parts.map((condition) => ({ condition, rule: decode(condition) }));
  const catalogue = scopedCatalogue(scope, candidateRows);
  const candidates = Map.groupBy(catalogue, ({ identity }) => identity);
  return [...candidates].slice(0, 12).map(([identity, records]) => {
    const facts = records.flatMap(({ source }) => extractFacts(source)).filter((fact) => fact.product === identity);
    const checks: Check[] = rules.map(({ condition, rule }) => ({ condition,
      ...(rule.kind === "numeric" && rule.field === "availability" ? evaluateStock(rule, scope, identity, business) : evaluateTechnical(rule, facts)),
    }));
    const verdict: Verdict = checks.some((check) => check.verdict === "fails") ? "fails" :
      checks.some((check) => check.verdict === "unknown") ? "unknown" : "meets";
    return { identity, verdict, checks };
  });
}

// V1 has no recommendation evidence envelope. Protect compound open-ended selections from partial literal matches.
export function needsRecommendationEvidence(question: string) {
  return /\b(?:which|what|welch\w*)\b/iu.test(question) &&
    /\b(?:meets?|satisf(?:y|ies)|requirements?|erfüllt|anforderungen)\b/iu.test(question) &&
    /\b(?:minimum|maximum|at least|at most|mindestens|höchstens|compatible|kompatibel)\b/iu.test(question);
}
