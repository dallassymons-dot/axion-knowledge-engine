const attributes = {
  inlet: /\b(?:inlet(?: diameter)?|einlass(?:durchmesser)?)\b/iu,
  weight: /\b(?:weight|gewicht)\b/iu,
  voltage: /\b(?:voltage|nennspannung|spannung)\b/iu,
  power: /\b(?:power|nennleistung|leistung)\b/iu,
  capacity: /\b(?:capacity|kapazität|tankvolumen)\b/iu,
  airflow: /\b(?:airflow|air flow|luftstrom)\b/iu,
  pressure: /\b(?:pressure|druck)\b/iu,
  temperature: /\b(?:temperature(?: range)?|temperatur(?:bereich)?)\b/iu,
  price: /\b(?:price|cost|pricing|preis|stückpreis|gesamtpreis|gesamtkosten|kosten|kostet|how much)\b/iu,
  warranty: /\b(?:warranty|garantie|gewährleistung)\b/iu,
  accessory: /\b(?:accessor(?:y|ies)|compatib\w*|fits?|zubehör|kompatib\w*|passt)\b/iu,
  maintenance: /\b(?:maintenance|service interval|inspektionsintervall|wartung(?:sintervall)?)\b/iu,
  availability: /\b(?:availability|available|stock|verfügbar\w*|lagerbestand)\b/iu,
  procedure: /\b(?:procedure|installation|cleaning|anleitung|reinigung|verfahren)\b/iu,
};
export type Attribute = keyof typeof attributes;
const attributeNames = Object.keys(attributes) as Attribute[];

export function identifiers(text: string) {
  return (text.match(/[A-Za-z0-9]+(?:[-_./][A-Za-z0-9]+)*/g) ?? [])
    .filter((term) => term.length <= 40 && !/^\d+(?:\.\d+)?(?:mm|cm|kg|mg|mv|kv|kw|ml|bar|kpa|hz|v|w|l)$/iu.test(term) && /[a-z]/i.test(term) && (/\d/.test(term) || /^[A-Z]{2,}(?:-[A-Z]{2,})+$/.test(term)));
}
export function fold(text: string) { return text.normalize("NFC").toLowerCase(); }
export function attributesIn(text: string, candidates: readonly Attribute[] = attributeNames) {
  return candidates.filter((name) => attributes[name].test(text));
}

const mappedLabels: Record<string, string> = {
  "inlet diameter": "inlet", einlassdurchmesser: "inlet", gewicht: "weight", "rated voltage": "voltage", spannung: "voltage",
  "rated power": "power", leistung: "power", "tank capacity": "capacity", kapazität: "capacity", luftstrom: "airflow",
  druck: "pressure", "temperature range": "temperature", temperaturbereich: "temperature", "unit price": "price",
  stückpreis: "price", "warranty period": "warranty", garantie: "warranty", "compatible accessory": "accessory",
  zubehör: "accessory", "maintenance interval": "maintenance", wartungsintervall: "maintenance",
};
// Mirrors D7.1's d71_attribute SQL catalog.
export const brokerAttribute = (label: string) => Object.hasOwn(mappedLabels, label) ? mappedLabels[label] : label;

export function attributeLabel(label: string): Attribute | undefined {
  const text = brokerAttribute(fold(label).trim());
  if (text === "accessory" || text === "compatibility") return "accessory";
  if (text === "inlet diameter") return "inlet";
  return attributeNames.find((name) => {
    const match = attributes[name].exec(text);
    return match?.[0] === text;
  });
}

const counts: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  null: 0, ein: 1, eins: 1, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10 };

function parseQuantity(text: string, products: string[]): number | undefined {
  const quantities = new Set<number>();
  const token = /(?<![\p{L}\p{N}.,_+/-])(\d{1,6}|zero|one|two|three|four|five|six|seven|eight|nine|ten|null|ein|eins|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn)(?![\p{L}\p{N}_/+-]|[.,]\d)(?=\s|[?!.,]|$)/giu;
  for (const match of text.matchAll(token)) {
    const digits = match[1];
    const after = text.slice(match.index + digits.length).trimStart();
    const before = text.slice(0, match.index);
    if (/\b(?:minus|negative|negativ)\s*$/iu.test(before)) continue;
    if (/^(?:units?|pieces?|stück)\b/iu.test(after) || products.some((product) => identifiers(after)[0]?.toLowerCase() === fold(product) &&
      after.startsWith(fold(product))) || /\b(?:for|für|would|quantity|menge|what about)\s*$/iu.test(before)) {
      quantities.add(counts[digits] ?? Number(digits));
    }
  }
  return quantities.size === 1 ? [...quantities][0] : undefined;
}

export function understand(question: string) {
  const original = question;
  const text = fold(question);
  const products = [...new Set(identifiers(question))];
  const tax = /\b(?:vat|mwst|mehrwertsteuer|tax)\b/i.test(text);
  const requested = attributesIn(question);
  if (tax && !requested.includes("price")) requested.push("price");
  const hasProcedure = requested.includes("procedure");
  const wanted = hasProcedure && !/\b(?:interval|intervall|every|häufig)\b/iu.test(text) ?
    requested.filter((name) => name !== "maintenance") : requested;
  const quantity = parseQuantity(text, products);
  const currency = /\b(CHF|EUR|USD|GBP)\b/i.exec(question)?.[1].toUpperCase();
  const targetUnit = /\b(?:to|in|umgerechnet in|nach)\s+(mm|cm|m|kg|g|mv|v|kv|w|kw|ml|l|pa|kpa|bar|mbar|m³\/h|l\/min|°c|°f|k)(?=[\s?.!,;]|$)/iu.exec(text)?.[1];
  const calculation: "total" | "difference" | "percentage" | "conversion" | undefined = /\b(?:percent(?:age)?|prozent(?:ual)?)\b/iu.test(text) && products.length > 1 ? "percentage" :
    /\b(?:difference|differenz|unterschied)\b/iu.test(text) ? "difference" :
    targetUnit ? "conversion" : (quantity !== undefined || /\b(?:total price|total cost|gesamtpreis|gesamtkosten)\b/iu.test(text)) && wanted.includes("price") ? "total" : undefined;
  const comparator = /\b(?:compare|comparison|versus|vs|vergleich\w*|gegenüber)\b/iu.test(text);
  const bound = /\b(?:minimum|minimal\w*|min\.)\s/iu.test(text) ? "minimum" as const :
    /\b(?:maximum|maximal\w*|max\.)\s/iu.test(text) ? "maximum" as const : undefined;
  const followUp = /\b(?:those two|that model|the larger|the smaller|the german version|that in|die deutsche version|(?:is|does|will|can) (?:that|it|this)|passt das|das auf deutsch|größere[ns]?)\b/iu.test(text)
    || (!products.length && (/\bist das\b/iu.test(text) || calculation === "total" || /\b(?:what about|would .* cost|ist das kompatibel)\b/iu.test(text)));
  const language = /\b(?:auf deutsch|in german|welch\w*|wie viel|kannst|ist das|bei|von|beträgt|passen)\b/iu.test(text) ? "de" : "en";
  const family = /\b(?:family|familie|series|baureihe|serie)\b/iu.test(text);
  const scope = /\b(?:wholesale|gross profit|margin|overnight|bulk discount|burst strength|großhandel|marge)\b/iu.exec(text)?.[0];
  return { original, text, products, wanted, quantity, currency, targetUnit, calculation, comparator, bound, followUp, family, scope, tax, language };
}
export type Query = ReturnType<typeof understand>;
