import { parentPort, workerData } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { fromBuffer, type ZipFile } from "yauzl";
import { SaxesParser } from "saxes";
import { collectBytes } from "./security.ts";
import { documentLimit, InvalidDocument } from "./broker.ts";
import { csvRows, describeRows, xlsxRows } from "./spreadsheets.ts";
import type { Passage } from "./extraction.ts";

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

async function extract(bytes: Buffer, mime: string) {
  if (!bytes.length || bytes.length > documentLimit) throw new InvalidDocument("invalid_document");
  if (!["text/plain", "text/markdown", "application/pdf",
    "text/csv", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"].includes(mime))
    throw new InvalidDocument("unsupported_format");
  const output: Passage[] = [];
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
      data: Uint8Array.from(bytes), stopAtErrors: true, standardFontDataUrl, useSystemFonts: false, useWasm: false,
    });
    try {
      const pdf = await task.promise;
      if (pdf.numPages > maxPages) throw new InvalidDocument("invalid_document");
      for (let index = 1; index <= pdf.numPages; index++) {
        const page = await pdf.getPage(index);
        const content = await page.getTextContent();
        append(content.items.map((item) => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join(""), index);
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
  if (!output.length || output.length > 250 || output.reduce((total, row) => total + row.body.length, 0) > maxCharacters) throw new InvalidDocument("invalid_document");
  return output;
}

try {
  parentPort?.postMessage({ passages: await extract(Buffer.from(workerData.bytes), workerData.mime) });
} catch (error) {
  parentPort?.postMessage({ error: error instanceof InvalidDocument ? error.code : "invalid_document" });
}
