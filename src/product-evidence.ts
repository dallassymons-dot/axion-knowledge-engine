type ProductPassage = { passageId: string; excerpt: string };

function tokens(text: string) {
  return text.normalize("NFKC").toLowerCase().match(/[a-z0-9_-]+/g) ?? [];
}

function productCodes(question: string) {
  return new Set(tokens(question).filter((token) =>
    /^[a-z0-9][a-z0-9_-]{0,38}[a-z0-9]$/.test(token) && /[a-z]/.test(token) && /[0-9]/.test(token)));
}

function rowCode(excerpt: string) {
  return /(?: · | \| )(?:Product Code|SKU):\s*([a-z0-9_-]+)\s*(?:\||$)/i.exec(excerpt)?.[1].toLowerCase();
}

export function exactProductEvidence<T extends ProductPassage>(question: string, passages: T[]): T[] {
  const codes = productCodes(question);
  if (!codes.size) return passages;
  return passages.filter(({ excerpt }) => {
    // A compatibility row can mention several codes, but its specifications belong to its own SKU.
    const code = rowCode(excerpt);
    if (code && !/\b(?:compatib\w*|accessor\w*|fit\w*)\b/i.test(question)) return codes.has(code);
    return tokens(excerpt).some((token) => codes.has(token));
  });
}

export function priceEvidence(question: string, passages: ProductPassage[]) {
  const codes = productCodes(question);
  const normalized = question.normalize("NFKC").trim();
  const lookup = /^(?:(?:what is the )?(?:unit )?price (?:of|for)|how much is)\s+([a-z0-9_-]+)\s*\??$/i.exec(normalized)
    ?? /^what is the ([a-z0-9_-]+) (?:unit )?price\s*\??$/i.exec(normalized);
  const code = lookup?.[1].toLowerCase();
  if (!code || !codes.has(code)) return;
  const prices = new Map<string, { value: string; quote: { passageId: string; quote: string } }>();
  for (const { passageId, excerpt } of passages) {
    if (rowCode(excerpt) !== code || excerpt.length > 1800) continue;
    const price = /(?: · | \| )Price:\s*(?:([A-Z]{3}) )?(\d{1,16})(?:\.(\d{1,4}))?\s*(?:\||$)/i.exec(excerpt);
    if (!price) continue;
    const columnCurrency = / \| Currency:\s*([A-Z]{3})\s*(?:\||$)/i.exec(excerpt)?.[1].toUpperCase();
    const inlineCurrency = price[1]?.toUpperCase();
    if (inlineCurrency && columnCurrency && inlineCurrency !== columnCurrency) continue;
    const currency = inlineCurrency ?? columnCurrency ?? "";
    // Compare decimal text exactly and preserve the original formatting in the citation.
    const value = `${BigInt(price[2])}.${(price[3] ?? "").padEnd(4, "0")}`;
    const quote = { passageId, quote: excerpt };
    const prior = prices.get(currency);
    if (prior && prior.value !== value) return { conflicting: true, quotes: [prior.quote, quote] };
    if (!prior) prices.set(currency, { value, quote });
  }
  if (prices.size) return { conflicting: false, quotes: [...prices.values()].slice(0, 5).map(({ quote }) => quote) };
}
