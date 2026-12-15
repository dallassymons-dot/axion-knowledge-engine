import { parentPort, workerData } from "node:worker_threads";
import { performance } from "node:perf_hooks";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { fromBuffer, type ZipFile } from "yauzl";
import { SaxesParser } from "saxes";
import { collectBytes } from "./security.ts";
import { documentLimit, InvalidDocument } from "./broker.ts";
import { csvRows, describeRows, xlsxRows } from "./spreadsheets.ts";
import type { Passage } from "./extraction.ts";
import { imagePixelLimit } from "./multimodal/image.ts";
import { reconstructPositionedTable, reconstructTable } from "./multimodal/layout.ts";
import type { OcrPage } from "./multimodal/ocr.ts";

const maxCharacters = 240000;
const maxPages = 200;
const wordNamespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function docxText(bytes: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    fromBuffer(bytes, { lazyEntries: true, validateEntrySizes: true }, (error, zip: ZipFile) => {
      if (error) { reject(error); return; }
      let entries = 0;
      zip.on("error", reject);
      zip.on("end", () => reject(new Error("DOCX has no document")));
      zip.on("entry", (entry) => {
        if (++entries > 2048) { zip.close(); reject(new Error("DOCX contains too many entries")); return; }
        if (entry.fileName !== "word/document.xml") { zip.readEntry(); return; }
        if (entry.uncompressedSize > 2 * 1024 * 1024) { zip.close(); reject(new Error("DOCX XML is too large")); return; }
        zip.openReadStream(entry, async (error, stream) => {
          try {
            if (error) throw error;
            const xml = new TextDecoder("utf-8", { fatal: true }).decode(await collectBytes(stream, 2 * 1024 * 1024));
            const parser = new SaxesParser({ xmlns: true });
            let wordDocument = false;
            let inText = false;
            let paragraph = "";
            let row: string[] | undefined;
            let cell: string[] | undefined;
            const lines: string[] = [];
            parser.on("doctype", () => { throw new Error("DOCTYPE is not supported"); });
            parser.on("opentag", (tag) => {
              inText = tag.uri === wordNamespace && tag.local === "t";
              if (tag.uri !== wordNamespace) return;
              if (tag.local === "document") wordDocument = true;
              if (tag.local === "tr") {
                if (row) throw new Error("Nested DOCX tables are unsupported");
                row = [];
              }
              if (tag.local === "tc") cell = [];
              if (tag.local === "tab" || tag.local === "br") paragraph += " ";
            });
            parser.on("text", (text) => { if (inText) paragraph += text; });
            parser.on("closetag", (tag) => {
              inText = false;
              if (tag.uri !== wordNamespace) return;
              if (tag.local === "p") {
                (cell ?? lines).push(paragraph.trim());
                paragraph = "";
              }
              if (tag.local === "tc") { row?.push(cell?.join(" ") ?? ""); cell = undefined; }
              if (tag.local === "tr" && row) { lines.push(row.join(" | ")); row = undefined; }
            });
            parser.write(xml).close();
            if (!wordDocument) throw new Error("Invalid DOCX document");
            resolve(lines.join("\n"));
          } catch (error) {
            reject(error);
          } finally {
            zip.close();
          }
        });
      });
      zip.readEntry();
    });
  });
}

function passagesFor(text: string, pageNumber: number | null): Passage[] {
  const output: Passage[] = [];
  let chunk = "";
  for (const line of text.normalize("NFC").split(/\r\n?|\n/u)) {
    const tokens = line.trim().split(/\s+/u).filter(Boolean);
    let separator = "\n";
    for (const token of tokens) {
      if (token.length > 1800) throw new InvalidDocument("invalid_document");
      if (chunk && chunk.length + token.length + 1 > 1800) {
        output.push({ body: chunk, pageNumber });
        chunk = "";
      }
      chunk = chunk ? `${chunk}${separator}${token}` : token;
      separator = " ";
    }
  }
  if (chunk) output.push({ body: chunk, pageNumber });
  return output;
}

type PageCanvas = {
  canvas: Parameters<import("pdfjs-dist").PDFPageProxy["render"]>[0]["canvas"] & { toBuffer(mime: "image/png"): Buffer };
};
type CanvasFactory = {
  create(width: number, height: number): PageCanvas;
  destroy(target: PageCanvas): void;
};

async function extract(bytes: Buffer, mime: string, inspect: boolean) {
  if (!bytes.length || bytes.length > documentLimit) throw new InvalidDocument("invalid_document");
  if (!["text/plain", "text/markdown", "application/pdf",
    "text/csv", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"].includes(mime))
    throw new InvalidDocument("unsupported_format");
  const output: Passage[] = [];
  const pages: Array<{ pageNumber: number; method: "embedded_text" | "empty" } | OcrPage> = [];
  let total = 0;
  const append = (text: string, page: number | null) => {
    total += text.length;
    if (total > maxCharacters) throw new InvalidDocument("invalid_document");
    output.push(...passagesFor(text, page));
    if (output.length > 250) throw new InvalidDocument("invalid_document");
  };

  if (mime === "application/pdf") {
    if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new InvalidDocument("invalid_document");
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const standardFontDataUrl = fileURLToPath(new URL("../../standard_fonts/", import.meta.resolve("pdfjs-dist/legacy/build/pdf.mjs")));
    const task = getDocument({
      data: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), verbosity: 0, stopAtErrors: true, standardFontDataUrl, useSystemFonts: false, useWasm: false,
      ...(inspect ? { maxImageSize: imagePixelLimit, canvasMaxAreaInBytes: 16_000_000 } : {}),
    });
    try {
      const pdf = await task.promise;
      if (pdf.numPages > maxPages) throw new InvalidDocument("invalid_document");
      let scans = 0;
      for (let index = 1; index <= pdf.numPages; index++) {
        const page = await pdf.getPage(index);
        const content = await page.getTextContent();
        const runs = content.items.filter((item) => "str" in item);
        const text = runs.map((item) => item.str + (item.hasEOL ? "\n" : " ")).join("");
        const explicitTable = reconstructTable(text);
        const table = explicitTable.length ? explicitTable : reconstructPositionedTable(runs);
        if (table.length) for (const row of table) append(row, index);
        else append(text, index);
        if (inspect) {
          // Avoid reprocessing searchable pages. Short captions on scanned pages still get OCR.
          if ((text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 30) pages.push({ pageNumber: index, method: "embedded_text" });
          else if (++scans > 6) pages.push({ pageNumber: index, type: "scanned_page", method: "local_tesseract", status: "limit", lines: [] });
          else {
            try {
              const renderStarted = performance.now();
              const original = page.getViewport({ scale: 1 });
              const scale = Math.min(260 / 72, 2500 / Math.max(original.width, original.height),
                Math.sqrt((imagePixelLimit - 5200) / (original.width * original.height)));
              const viewport = page.getViewport({ scale });
              const factory = pdf.canvasFactory as CanvasFactory;
              const target = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
              let image: Buffer;
              try {
                await page.render({ canvas: target.canvas, viewport }).promise;
                image = target.canvas.toBuffer("image/png");
              } finally { factory.destroy(target); }
              const reply = once(parentPort!, "message");
              parentPort!.postMessage({ image, pageNumber: index, dpi: Math.round(scale * 72), renderMs: Math.round(performance.now() - renderStarted) });
              const [observation] = await reply as [OcrPage];
              pages.push(observation);
            } catch {
              pages.push({ pageNumber: index, type: "scanned_page", method: "local_tesseract", status: "unavailable", lines: [] });
            }
          }
        }
        page.cleanup();
      }
    } finally {
      await task.destroy();
    }
  } else if (mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") {
    if (!bytes.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]))) throw new InvalidDocument("invalid_document");
    output.push(...await xlsxRows(bytes));
  } else if (mime.startsWith("text/")) {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/u.test(text) ||
      bytes.subarray(0, 5).equals(Buffer.from("%PDF-")) || bytes.subarray(0, 2).equals(Buffer.from("PK")))
      throw new InvalidDocument("invalid_document");
    if (mime === "text/csv") output.push(...describeRows("CSV", csvRows(text).map((row, index) => [index + 1, row])));
    else append(text, null);
  } else {
    if (!bytes.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]))) throw new InvalidDocument("invalid_document");
    append(await docxText(bytes), null);
  }
  if ((!inspect && !output.length) || output.length > 250 || output.reduce((total, row) => total + row.body.length, 0) > maxCharacters) throw new InvalidDocument("invalid_document");
  return { passages: output, pages };
}

try {
  const raw: Uint8Array = workerData.bytes;
  const bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  parentPort?.postMessage(await extract(bytes, workerData.mime, workerData.inspect));
} catch (error) {
  parentPort?.postMessage({ error: error instanceof InvalidDocument ? error.code : "invalid_document" });
}
