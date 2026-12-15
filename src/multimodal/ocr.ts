import { operationLimit } from "../operations.ts";
import { performance } from "node:perf_hooks";
import { spawn } from "node:child_process";
import { unsafeEvidence } from "../product-evidence.ts";
import { checkedImage } from "./image.ts";

export type Language = "eng" | "deu" | "eng+deu";
export type Region = { x: number; y: number; width: number; height: number };
export type OcrLine = { text: string; confidence: number; region: Region };
export type OcrPage = {
  pageNumber: number | null;
  method: "local_tesseract";
  type: "scanned_page" | "product_image" | "technical_diagram";
  status: "observed" | "unreadable" | "unsafe" | "unavailable" | "limit";
  width?: number;
  height?: number;
  lines: OcrLine[];
  ocrMs?: number;
  renderMs?: number;
  reused?: boolean;
};
export type OcrOptions = { language: Language; dataDirectory?: string };
const defaultOptions: OcrOptions = { language: "eng" };
const processLimit = operationLimit("AXION_MAX_OCR_PROCESSES", 2);
let active = 0;

function ocrLines(tsv: string, bounds: { width: number; height: number }): OcrLine[] {
  const groups = new Map<string, { words: string[]; left: number; top: number; right: number; bottom: number; confidence: number }>();
  const rows = tsv.trimEnd().split("\n");
  if (rows.length > 4001 || !rows[0]?.startsWith("level\tpage_num\t")) throw new Error("Invalid OCR response");
  for (const row of rows.slice(1)) {
    const fields = row.split("\t");
    if (fields[0] !== "5" || fields.length !== 12 || !fields[11].trim()) continue;
    const [left, top, width, height, confidence] = fields.slice(6, 11).map(Number);
    if (![left, top, width, height].every(Number.isSafeInteger) || left < 0 || top < 0 || width < 1 || height < 1 ||
      left + width > bounds.width || top + height > bounds.height || !(confidence >= 0 && confidence <= 100)) continue;
    const key = fields.slice(1, 5).join(":");
    const group = groups.get(key) ?? { words: [], left, top, right: left + width, bottom: top + height, confidence };
    group.words.push(fields[11].trim().normalize("NFC"));
    group.left = Math.min(group.left, left);
    group.top = Math.min(group.top, top);
    group.right = Math.max(group.right, left + width);
    group.bottom = Math.max(group.bottom, top + height);
    group.confidence = Math.min(group.confidence, confidence);
    groups.set(key, group);
  }
  if (groups.size > 180) throw new Error("OCR result exceeds the line budget");
  return [...groups.values()].map(({ words, left, top, right, bottom, confidence }) => ({
    text: words.join(" "), confidence, region: { x: left, y: top, width: right - left, height: bottom - top },
  }));
}

function runTesseract(bytes: Buffer, options: OcrOptions, signal: AbortSignal, dpi: number): Promise<string> {
  signal.throwIfAborted();
  const args = ["stdin", "stdout", "--dpi", String(Math.max(70, Math.min(260, dpi))), "--psm", "6", "-l", options.language,
    ...(options.dataDirectory ? ["--tessdata-dir", options.dataDirectory] : []), "-c", "tessedit_create_tsv=1"];
  return new Promise((resolve, reject) => {
    const child = spawn("tesseract", args, {
      env: { PATH: "/usr/bin:/bin:/usr/local/bin", LANG: "C.UTF-8", OMP_THREAD_LIMIT: "1" },
      stdio: ["pipe", "pipe", "ignore"], signal, killSignal: "SIGKILL",
    });
    const chunks: Buffer[] = [];
    let outputBytes = 0;
    let failure: Error | undefined;
    child.stdout.on("data", (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes <= 512_000) chunks.push(chunk);
      else {
        failure = new Error("OCR result exceeds the byte budget");
        child.kill("SIGKILL");
      }
    });
    child.stdin.on("error", () => child.kill("SIGKILL"));
    child.on("error", (error) => { failure = error; });
    child.on("close", (code) => {
      if (failure || code !== 0) reject(failure ?? new Error("Local OCR failed"));
      else resolve(Buffer.concat(chunks).toString("utf8"));
    });
    child.stdin.end(bytes);
  });
}

export async function observeImage(bytes: Buffer, mime: string, input: Pick<OcrPage, "pageNumber" | "type">,
  signal: AbortSignal, options = defaultOptions, dpi = 200): Promise<OcrPage> {
  signal.throwIfAborted();
  const start = performance.now();
  const bounds = checkedImage(bytes, mime);
  const base = { ...input, ...bounds, method: "local_tesseract" as const };
  if (active >= processLimit) return { ...base, status: "limit", lines: [] };
  active++;
  try {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
    const lines = ocrLines(await runTesseract(bytes, options, deadline, dpi), bounds);
    if (unsafeEvidence(lines.map(({ text }) => text).join(" "))) return { ...base, status: "unsafe", lines: [], ocrMs: Math.round(performance.now() - start) };
    return { ...base, status: lines.some(({ confidence, text }) => confidence >= 55 && /\p{L}{2}/u.test(text)) ? "observed" : "unreadable", lines, ocrMs: Math.round(performance.now() - start) };
  } catch {
    signal.throwIfAborted();
    return { ...base, status: "unavailable", lines: [] };
  } finally {
    active--;
  }
}
