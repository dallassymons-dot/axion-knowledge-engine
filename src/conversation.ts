import { understand, type Query } from "./query.ts";

const sameProduct = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export function resolveFollowUp(query: Query, previousQuestions: readonly string[]): Query {
  if (!query.followUp) return query;
  // Only use a bounded previous user question with an explicit referent. Never infer size or geography.
  if (/\b(?:larger|smaller|german version|larger model|größer\w*|kleiner\w*|deutsche version)\b/iu.test(query.original)) return query;
  let anchor: Query | undefined;
  for (let index = previousQuestions.length - 1; index >= 0; index--) {
    const candidate = understand(previousQuestions[index]);
    if (!candidate.followUp && candidate.products.length) { anchor = candidate; break; }
  }
  if (!anchor) return query;
  const pair = query.calculation === "difference" || query.calculation === "percentage";
  if (anchor.products.length !== (pair ? 2 : 1)) return query;
  if (query.products.length && !query.wanted.includes("accessory")) return query;
  const products = [...anchor.products, ...query.products.filter((model) => !anchor.products.some((past) => sameProduct(past, model)))];
  if (products.length > 2) return query;

  // These are original tokens from the signed question and authorised past user input.
  // The broker independently checks the query against that same bounded history.
  const quote = `${query.original} ${anchor.original}`;
  if (quote.length > 4000) return query;
  const tax = query.tax;
  const wanted: Query["wanted"] = tax ? ["price"] : query.wanted.length ? query.wanted : anchor.wanted;
  if (pair && wanted.length !== 1) return query;
  return {
    ...query, original: quote, text: quote.toLowerCase(), wanted, products,
    currency: query.currency ?? (wanted.includes("price") ? anchor.currency : undefined),
    targetUnit: query.targetUnit,
    calculation: query.calculation ?? (wanted.includes("price") && query.quantity ? "total" : undefined),
    followUp: false,
  };
}
