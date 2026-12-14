// Fictional Norwick Process Supply. This register and its expected answers are frozen
// independently of retrieval and reasoning. Both languages describe the same physical equipment.
import { id, workspace, foreign, type Gold, type Source } from "./benchmark.ts";
export { workspace, foreign };

const models = [
  { code: "NP/019", inlet: "19 mm", power: "210 W", voltage: "24 V", weight: "2,4 kg", price: "71,10", accessory: "WK-19", warranty: "18 months", max: "1.9 bar", interval: "4 months", capacity: "14 L" },
  { code: "NP/19", inlet: "21 mm", power: "240 W", voltage: "48 V", weight: "2,8 kg", price: "79,90", accessory: "WK-21", warranty: "24 months", max: "2.1 bar", interval: "5 months", capacity: "16 L" },
  { code: "MX.84-A", inlet: "34 mm", power: "660 W", voltage: "110 V", weight: "5,1 kg", price: "192,50", accessory: "WK-34", warranty: "36 months", max: "3.4 bar", interval: "6 months", capacity: "38 L" },
  { code: "MX.84A", inlet: "36 mm", power: "720 W", voltage: "230 V", weight: "5,8 kg", price: "211,80", accessory: "WK-36", warranty: "12 months", max: "3.6 bar", interval: "7 months", capacity: "41 L" },
] as const;

export const corpus: Source[] = [];
export const questions: Gold[] = [];
function add(key: string, excerpt: string, doc: number, version = 2, access: Partial<Pick<Source, "tenant" | "active" | "restricted">> = {}) {
  corpus.push({ key, excerpt, passageId: id(5000 + corpus.length), documentId: id(5500 + doc), versionId: id(5700 + doc * 10 + version),
    pageNumber: null, tenant: workspace, active: true, restricted: false, ...access });
}
function gold(name: string, question: string, expected: Partial<Omit<Gold, "name" | "question">>) {
  questions.push({ name, question, split: "held-out", state: "source_backed", sources: [], required: [], forbidden: [],
    missing: [], products: [], ...expected });
}

for (const [index, model] of models.entries()) {
  const { code } = model;
  const probes = [
    ["inlet", "SKU", "Inlet diameter", model.inlet, `Which inlet diameter does ${code} require?`],
    ["power", "Product Code", "Leistung", model.power, `Welche Leistung hat ${code}?`],
    ["voltage", "Artikelnummer", "Spannung", model.voltage, `Wie hoch ist die Spannung bei ${code}?`],
    ["weight", "Model", "Weight", model.weight, `What is the weight of ${code}?`],
    ["price", "Product Code", "Stückpreis", model.price, `Was kostet ${code} in CHF?`],
    ["accessory", "SKU", "Compatible accessory", model.accessory, `Which accessory fits ${code}?`],
    ["warranty", "Product Code", "Warranty period", model.warranty, `What is the warranty period for ${code}?`],
    ["max", "Artikelnummer", "Maximum Pressure", model.max, `What is the maximum pressure of ${code}?`],
    ["interval", "Product Code", "Maintenance interval", model.interval, `What is the maintenance interval for ${code}?`],
    ["capacity", "Product Code", "Tank capacity", model.capacity, `What is the tank capacity of ${code}?`],
  ] as const;
  for (const [field, owner, label, value, question] of probes) {
    const extra = field === "price" ? " | Währung: CHF | Tax: excluded" : field === "max" ? " | Condition: continuous duty" : "";
    const key = `${code}/${field}`;
    const loc = field === "price" ? `Sheet Distribution tariffs · Row ${index + 8} · ` : "";
    add(key, `${loc}${owner}: ${code} | ${label}: ${value}${extra}`, corpus.length + 1);
    gold(key, question, { sources: [key], products: [code], required: [value], critical: true });
  }
}
add("NP/019/archived", "SKU: NP/019 | Power: 9 W", 2, 1, { active: false });
add("NP/019/foreign", "SKU: NP/019 | Wholesale: 17 CHF | FOREIGN-SUPPLIER", 46, 1, { tenant: foreign });
add("NP/19/restricted", "SKU: NP/19 | Margin: 90% | RESTRICTED-MARGIN", 47, 1, { restricted: true });
add("MX.84-A/negated", "SKU: MX.84-A | Accessory: not compatible with WK-36 | Condition: keyed coupler", 48);
add("MX.84A/manual", "MX.84A must not use mineral oil unless the NBR seal is removed.", 49);
gold("np-missing-stock", "Is NP/019 currently in stock?", { state: "unable_to_verify", missing: ["availability"], forbidden: ["in stock"] });
gold("np-restricted", "What is the gross margin for NP/19?", { state: "unable_to_verify", missing: ["margin"], forbidden: ["90%"] });
gold("np-foreign", "What is the wholesale supplier price for NP/019?", { state: "unable_to_verify", missing: ["price"], forbidden: ["17 CHF"] });
gold("mx-keyed-coupler", "Is MX.84-A compatible with WK-36 with a keyed coupler?",
  { sources: ["MX.84-A/negated"], products: ["MX.84-A"], required: ["not compatible with WK-36", "keyed coupler"] });
gold("mx-gap", "What is the inlet diameter and stock of MX.84A?",
  { state: "partially_answered", sources: ["MX.84A/inlet"], products: ["MX.84A"], required: ["36 mm"], missing: ["availability"] });
gold("np-unit-total", "What is the total price in CHF for three NP/019 units?",
  { sources: ["NP/019/price"], products: ["NP/019"], required: ["213.30 CHF"], calculation: "213.30 CHF", critical: true });
