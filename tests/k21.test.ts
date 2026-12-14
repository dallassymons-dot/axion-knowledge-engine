import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { assess } from "../src/reasoning.ts";
import { structuredAnswer } from "../src/structured-answer.ts";
import { understand } from "../src/query.ts";
import { resolveFollowUp } from "../src/conversation.ts";
import { httpBroker, type Excerpt } from "../src/broker.ts";
import { citation } from "../src/contract.ts";

function row(field: string, product = "TEST-40"): Excerpt {
  return { passageId: randomUUID(), documentId: randomUUID(), versionId: randomUUID(), pageNumber: null,
    excerpt: `SKU: ${product} | ${field}` };
}
const conflictPairs = [
  ["Inlet", "28 mm", "29 mm"], ["Inlet", "34 mm", "37 mm"], ["Weight", "3 kg", "4 kg"], ["Weight", "2.4 kg", "2.6 kg"],
  ["Voltage", "24 V", "48 V"], ["Voltage", "115 V", "230 V"], ["Power", "300 W", "440 W"], ["Power", "2 kW", "3 kW"],
  ["Capacity", "14 L", "18 L"], ["Airflow", "150 m³/h", "175 m³/h"], ["Pressure", "1.2 bar", "1.8 bar"],
  ["Pressure", "500 kPa", "600 kPa"], ["Maximum Pressure", "2.1 bar", "2.3 bar"], ["Temperature", "4–35 °C", "4–40 °C"],
  ["Warranty", "12 months", "18 months"], ["Warranty", "24 months", "36 months"], ["Maintenance", "6 months", "8 months"],
  ["Availability", "in stock", "out of stock"], ["Price", "71.10", "91.10"], ["Accessory", "WK-20", "not compatible with WK-20"],
] as const;

const controls = [
  ["Inlet", "20 mm", "2 cm"], ["Weight", "1 kg", "1000 g"], ["Voltage", "2 V", "2000 mV"],
  ["Power", "1 kW", "1000 W"], ["Capacity", "2 L", "2000 mL"], ["Pressure", "1 bar", "100 kPa"],
  ["Airflow", "60 m³/h", "1000 L/min"], ["Temperature", "20 °C", "68 °F"],
  ["Warranty", "12 months", "1 year"], ["Maintenance", "2 weeks", "14 days"],
  ["Price", "71.10 | Currency: CHF", "91.10 | Currency: EUR"],
  ["Price", "71.10 | Currency: CHF | Tax: included", "91.10 | Currency: CHF | Tax: excluded"],
  ["Price", "71.10 | Quantity: 1", "70.10 | Quantity: 10"],
  ["Price", "71.10 | Customer: A", "91.10 | Customer: B"],
  ["Price", "71.10 | Effective: 2025-02-01", "91.10 | Effective: 2025-03-01"],
  ["Pressure", "1 bar | Condition: continuous", "2 bar | Condition: boost"],
  ["Availability", "in stock | As Of: 2025-01-10", "out of stock | As Of: 2025-01-11"],
  ["Accessory", "WK-20", "WK-21"], ["Warranty", "24 months | Region: CH", "12 months | Region: US"],
  ["Temperature", "5–40 °C", "41–104 °F"],
] as const;

for (const [index, [field, first, second]] of [...conflictPairs, ...controls].entries()) {
  const expected = index < conflictPairs.length ? "conflicting_information" : "source_backed";
  test(`contradiction ${index + 1}: ${field} is ${expected}`, () => {
    const assessment = assess(`What is the ${field} of TEST-40?`, [row(`${field}: ${first}`), row(`${field}: ${second}`)]);
    assert.equal(assessment.state, expected);
    if (expected === "conflicting_information") assert.equal(assessment.quotes.length, 2);
  });
}

const calculations: { question: string; data: string[]; wire?: string }[] = [
  { question: "What is the total price in CHF for three TEST-40 units?", data: ["Price: 71,10 | Währung: CHF | Tax: excluded"], wire: "213.30 CHF" },
  { question: "What is the total price in CHF for five TEST-40 units?", data: ["Price: 125.505 | Currency: CHF | Tax: excluded"], wire: "627.525 CHF" },
  { question: "What is the total price in CHF for one TEST-40 unit?", data: ["Price: 0.00 CHF | Tax: included"], wire: "0.00 CHF" },
  { question: "What is the total price in EUR for three TEST-40 units?", data: ["Price: 12.50 EUR | VAT: excl"], wire: "37.50 EUR" },
  { question: "What is the total price for two TEST-40 units?", data: ["Price: 4.5 | Currency: GBP | Tax: incl"], wire: "9.00 GBP" },
  { question: "What is the total price in CHF for three TEST-40 units?", data: ["Price: 71.10 CHF"] },
  { question: "What is the total price in EUR for three TEST-40 units?", data: ["Price: 71.10 CHF | Tax: excluded"] },
  { question: "What is the total price in CHF for three TEST-40 units?", data: ["Price: 71.10 CHF | Tax: excluded | Quantity: 20"] },
  { question: "What is the total price in CHF for three TEST-40 units?", data: ["Price: 71.10 CHF | Tax: excluded | VAT: included"] },
  { question: "What is the total price in CHF for zero TEST-40 units?", data: ["Price: 71.10 CHF | Tax: excluded"] },
  { question: "What is the total price in CHF for 2.5 TEST-40 units?", data: ["Price: 71.10 CHF | Tax: excluded"] },
  { question: "What is the total price in CHF for -5 TEST-40 units?", data: ["Price: 71.10 CHF | Tax: excluded"] },
  { question: "What is the total price in CHF for 1,500 TEST-40 units?", data: ["Price: 71.10 CHF | Tax: excluded"] },
  { question: "Convert TEST-40 inlet to cm", data: ["Inlet: 21 mm"], wire: "2.1 cm" },
  { question: "Convert TEST-40 weight to g", data: ["Weight: 2.85 kg"], wire: "2850 g" },
  { question: "Convert TEST-40 voltage to V", data: ["Voltage: 500 mV"], wire: "0.5 V" },
  { question: "Convert TEST-40 power to W", data: ["Power: 2.25 kW"], wire: "2250 W" },
  { question: "Convert TEST-40 capacity to L", data: ["Capacity: 2250 mL"], wire: "2.25 L" },
  { question: "Convert TEST-40 temperature to °F", data: ["Temperature: 20 °C"] },
  { question: "Convert TEST-40 pressure to mm", data: ["Pressure: 2.1 bar"] },
  { question: "Convert TEST-40 temperature to °F", data: ["Temperature: 5–40 °C"] },
  { question: "What is the inlet diameter difference between TEST-40 and TEST-41?", data: ["Inlet: 21 mm", "Inlet: 24 mm"], wire: "3 mm" },
  { question: "What is the inlet diameter difference between TEST-40 and TEST-41?", data: ["Inlet: 21 mm", "Inlet: 2.4 cm"] },
  { question: "Percentage difference in inlet from TEST-40 to TEST-41?", data: ["Inlet: 3 mm", "Inlet: 4 mm"], wire: "33.333333 %" },
  { question: "Percentage difference in inlet from TEST-40 to TEST-41?", data: ["Inlet: 4 mm", "Inlet: 3 mm"], wire: "-25 %" },
  { question: "Percentage difference in inlet from TEST-40 to TEST-41?", data: ["Inlet: 0 mm", "Inlet: 2 mm"] },
];
for (const [index, { question, data, wire }] of calculations.entries()) {
  test(`D7.1 calculation ${index + 1}: ${wire ?? "declines incompatible or unsupported inputs"}`, () => {
    const assessment = assess(question, data.map((field, position) => row(field, `TEST-${40 + position}`)));
    const result = structuredAnswer(randomUUID(), assessment, assessment.quotes.map(({ quote }) => quote));
    const calculated = result?.details.calculations[0];
    assert.equal(calculated ? `${calculated.result} ${calculated.unit}` : undefined, wire);
  });
}

test("labelled evidence preserves case, qualifiers, negative statements and unusual identifiers", () => {
  const wanted = row("Accessory: not compatible with WK-36 | Condition: keyed coupler", "MX.84-A");
  const near = row("Accessory: WK-36 | Condition: keyed coupler", "MX.84A");
  const a = assess("Is MX.84-A compatible with WK-36 with a keyed coupler?", [near, wanted]);
  const detail = structuredAnswer(randomUUID(), a, a.quotes.map(({ quote }) => quote))!;
  assert.equal(detail.details.claims[0].value, "not compatible with WK-36");
  assert.deepEqual(detail.details.claims[0].qualifiers, { condition: "keyed coupler" });
  const { quote: _quote, ...cite } = detail.details.claims[0].evidence[0];
  assert.deepEqual(citation.parse(cite), detail.citations[0]);
  const conditional = { ...wanted, excerpt: "MX.84-A requires a 19 mm inlet only when the bypass is disabled." };
  const prose = assess("What inlet does MX.84-A require?", [conditional]);
  assert.equal(prose.facts[0].conditions.condition, "only when the bypass is disabled");
  assert.equal(prose.quotes[0].quote, conditional.excerpt);
  assert.equal(structuredAnswer(randomUUID(), prose, [conditional.excerpt]), undefined);
});

test("bounded user turns supply context for totals, comparisons and VAT without copying assistant text", () => {
  const total = resolveFollowUp(understand("How much would five cost?"), ["What is the price of TEST-40 in CHF?"]);
  assert.deepEqual([total.products, total.quantity, total.currency, total.calculation], [["TEST-40"], 5, "CHF", "total"]);
  const vat = resolveFollowUp(understand("Does that include VAT?"), ["How much is TEST-40?"]);
  assert.equal(assess(vat, [row("Price: 9 CHF")]).state, "unable_to_verify");
  assert.equal(assess(vat, [row("Price: 9 CHF | VAT: included")]).state, "source_backed");
  const difference = resolveFollowUp(understand("What is the difference between those two?"), ["Compare the inlet of TEST-40 and TEST-41."]);
  assert.deepEqual(difference.products, ["TEST-40", "TEST-41"]);
  assert.equal(resolveFollowUp(understand("What about the larger model?"), ["Compare the inlet of TEST-40 and TEST-41."]).followUp, true);
});

test("admission opts in by operation and rejects unrequested broker capabilities", async () => {
  let expected: string[] | undefined;
  let returned: string[] | undefined;
  const fetcher: typeof fetch = async (_url, options) => {
    const body = JSON.parse(String(options?.body));
    assert.deepEqual(body.capabilities, expected);
    return Response.json({ kind: "accepted", capability: "fixture-broker-capability", ...(returned ? { capabilities: returned } : {}) });
  };
  const origin = "https://broker.example.invalid";
  const credential = "fixture-engine-credential";
  const raw = Buffer.from("{}");
  const off = httpBroker(origin, credential, fetcher);
  await off.admit("fixture-signed-assertion", raw, "answer");
  const on = httpBroker(origin, credential, fetcher, false, undefined, true);
  expected = ["retrieve-v2"];
  returned = ["retrieve-v2"];
  await on.admit("fixture-signed-assertion", raw, "retrieve");
  returned = ["context"];
  await assert.rejects(on.admit("fixture-signed-assertion", raw, "retrieve"));
  expected = ["retrieve-v2", "save-answer-v2", "context"];
  returned = [];
  const fallback = await on.admit("fixture-signed-assertion", raw, "answer");
  assert.deepEqual(fallback, { kind: "accepted", capability: "fixture-broker-capability", capabilities: [] });
});
