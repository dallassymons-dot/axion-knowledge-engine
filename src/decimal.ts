// BigInt rational arithmetic keeps source decimals exact, including currency.
export type Decimal = { n: bigint; d: bigint };
export function decimal(text: string): Decimal | undefined {
  if (!/^-?\d{1,16}(?:[.,]\d{1,6})?$/.test(text)) return;
  const [whole, fraction = ""] = text.replace("-", "").split(/[.,]/);
  return { n: BigInt(whole + fraction) * (text.startsWith("-") ? -1n : 1n), d: 10n ** BigInt(fraction.length) };
}
export const multiply = (a: Decimal, b: Decimal): Decimal => ({ n: a.n * b.n, d: a.d * b.d });
export const divide = (a: Decimal, b: Decimal): Decimal => b.n < 0n ?
  { n: -a.n * b.d, d: -a.d * b.n } : { n: a.n * b.d, d: a.d * b.n };
export const subtract = (a: Decimal, b: Decimal): Decimal => ({ n: a.n * b.d - b.n * a.d, d: a.d * b.d });
export const equal = (a: Decimal, b: Decimal) => a.n * b.d === b.n * a.d;
export function format(value: Decimal, places = 4, fixed = false) {
  const base = 10n ** BigInt(places);
  const magnitude = value.n < 0n ? -value.n : value.n;
  const rounded = (magnitude * base * 2n + value.d) / (2n * value.d);
  const sign = value.n < 0n && rounded !== 0n ? "-" : "";
  const fraction = (rounded % base).toString().padStart(places, "0");
  const tail = fixed ? fraction : fraction.replace(/0+$/, "");
  return `${sign}${rounded / base}${tail ? "." + tail : ""}`;
}

const groups = [
  ["mm", { mm: "1", cm: "10", m: "1000" }],
  ["g", { g: "1", kg: "1000" }],
  ["v", { mv: ".001", v: "1", kv: "1000" }],
  ["w", { w: "1", kw: "1000" }],
  ["ml", { ml: "1", l: "1000" }],
  ["pa", { pa: "1", kpa: "1000", mbar: "100", bar: "100000" }],
  ["l/min", { "l/min": "1", "m³/h": "1000/60" }],
] as const;
export function convert(amount: Decimal, from: string, to: string): Decimal | undefined {
  if (from === to) return amount;
  const temperatures = new Set(["°c", "°f", "k"]);
  if (temperatures.has(from) && temperatures.has(to)) {
    const freezing = decimal("32")!;
    const kelvinOffset = decimal("273.15")!;
    const celsius = from === "°f" ? multiply(subtract(amount, freezing), { n: 5n, d: 9n }) :
      from === "k" ? subtract(amount, kelvinOffset) : amount;
    if (to === "°f") return subtract(multiply(celsius, { n: 9n, d: 5n }), { n: -32n, d: 1n });
    return to === "k" ? subtract(celsius, { ...kelvinOffset, n: -kelvinOffset.n }) : celsius;
  }
  for (const [, units] of groups) {
    const map: Readonly<Record<string, string>> = units;
    if (!Object.hasOwn(map, from) || !Object.hasOwn(map, to)) continue;
    const factor = (unit: string) => {
      const [base, divisor = "1"] = map[unit].split("/");
      return divide(decimal(base.startsWith(".") ? "0" + base : base)!, decimal(divisor)!);
    };
    return divide(multiply(amount, factor(from)), factor(to));
  }
}
