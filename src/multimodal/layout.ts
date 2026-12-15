import { unsafeEvidence } from "../product-evidence.ts";
import { attributeLabel, fold } from "../query.ts";

export const productCode = /^[A-Z0-9]{1,18}(?:[-_./][A-Z0-9]{1,18}){0,3}$/iu;
export const modelLabel = /^(?:product code|model|modell|sku|artikelnummer|type|typ)$/iu;

export function reconstructTable(text: string): string[] {
  if (text.length > 24_000 || unsafeEvidence(text)) return [];
  const lines = text.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2 || lines.length > 80 || lines.some((line) => /[*†‡⁎]|\[\d+\]/u.test(line))) return [];
  const split = (line: string) => line.split(/\s*\|\s*/u);
  const header = split(lines[0]).map(fold);
  if (!modelLabel.test(header[0]) || header.length < 2 || header.length > 12 ||
    new Set(header.map((label) => attributeLabel(label) ?? label)).size !== header.length ||
    header.slice(1).some((label) => !attributeLabel(label) && !/^(?:condition|bedingung|scope|notes|operating mode)$/u.test(label)))
    return [];
  const rows = [];
  const models = new Set<string>();
  for (const line of lines.slice(1)) {
    const cells = split(line);
    if (cells.length !== header.length || cells.some((cell) => !cell || cell.length > 120 || /[:\t]/u.test(cell))) return [];
    if (cells.every((cell, index) => fold(cell) === header[index])) continue;
    const [code] = cells;
    if (!productCode.test(code) || !/[A-Z]/iu.test(code) || !/\d/u.test(code) || models.has(fold(code))) return [];
    models.add(fold(code));
    rows.push(cells.map((cell, index) => `${index === 0 ? "Model" : header[index]}: ${cell}`).join(" | "));
  }
  return rows;
}

type TextRun = { str: string; transform: number[]; width: number; dir?: string };

export function reconstructPositionedTable(runs: TextRun[]) {
  if (runs.length < 4 || runs.length > 240) return [];
  const lines: Array<{ baseline: number; runs: Array<{ text: string; x: number; width: number }> }> = [];
  for (const { str, transform, width, dir } of runs) {
    const text = str.trim();
    if (!text) continue;
    const [scale, skewY, skewX, height, x, y] = transform;
    if (dir === "rtl" || ![scale, skewY, skewX, height, x, y, width].every(Number.isFinite) ||
      scale <= 0 || height <= 0 || width <= 0 || Math.abs(skewY) > 0.01 || Math.abs(skewX) > 0.01) return [];
    const line = lines.find(({ baseline }) => Math.abs(baseline - y) <= 1.2);
    const run = { text, x, width };
    if (line) line.runs.push(run);
    else lines.push({ baseline: y, runs: [run] });
  }
  lines.sort((a, b) => b.baseline - a.baseline);
  const header = lines[0]?.runs.toSorted((a, b) => a.x - b.x);
  if (!header || header.length < 2 || header.length > 12 || !modelLabel.test(header[0].text)) return [];
  const mapped = [];
  for (const line of lines) {
    const cells = line.runs.toSorted((a, b) => a.x - b.x);
    if (cells.length !== header.length || cells.some(({ x, width }, i) =>
      Math.abs(x - header[i].x) > 3 || (i < header.length - 1 && x + width > header[i + 1].x - 5))) return [];
    mapped.push(cells.map(({ text }) => text).join(" | "));
  }
  return reconstructTable(mapped.join("\n"));
}
