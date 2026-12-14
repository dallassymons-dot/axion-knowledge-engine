import { fromBuffer } from "yauzl";
import { SaxesParser } from "saxes";
import { collectBytes } from "./security.ts";

const maxRows = 1800;
const maxColumns = 80;
const maxCell = 1000;

function bounded(cell: string) {
  if (cell.length > maxCell) throw new Error("Spreadsheet cell exceeds limit");
  return cell.trim();
}

export function csvRows(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let closed = false;
  const nextCell = () => {
    row.push(bounded(cell));
    if (row.length > maxColumns) throw new Error("Spreadsheet has too many columns");
    cell = "";
    closed = false;
  };
  const nextRow = () => {
    nextCell();
    rows.push(row);
    if (rows.length > maxRows) throw new Error("Spreadsheet has too many rows");
    row = [];
  };
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"' && input[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') { quoted = false; closed = true; }
      else cell += ch;
    } else if (ch === ",") nextCell();
    else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      nextRow();
    } else if (ch === '"' && !cell && !closed) quoted = true;
    else if (ch === '"' || closed) throw new Error("Malformed CSV quoting");
    else cell += ch;
    if (cell.length > maxCell) throw new Error("Spreadsheet cell exceeds limit");
  }
  if (quoted) throw new Error("Malformed CSV quoting");
  if (row.length || cell || closed) nextRow();
  return rows;
}

export function describeRows(sheet: string, rows: Iterable<[number, string[]]>) {
  let headers: string[] | undefined;
  const output: { body: string; pageNumber: null }[] = [];
  for (const [number, row] of rows) {
    if (!row.some(Boolean)) continue;
    if (!headers) headers = row;
    const cells = row.flatMap((value, index) => value ? [
      number === 1 ? value : `${headers?.[index] || `Column ${index + 1}`}: ${value}`,
    ] : []);
    const body = `Sheet ${sheet} · Row ${number} · ${cells.join(" | ")}`;
    if (body.length > 6000) throw new Error("Spreadsheet row exceeds limit");
    output.push({ body, pageNumber: null });
  }
  return output;
}

const worksheet = /^xl\/worksheets\/[A-Za-z0-9_.-]+\.xml$/;
function spreadsheetXml(bytes: Buffer): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    fromBuffer(bytes, { lazyEntries: true, validateEntrySizes: true }, (error, zip) => {
      if (error) return reject(error);
      const files = new Map<string, string>();
      let count = 0;
      let length = 0;
      zip.on("error", reject);
      zip.on("end", () => resolve(files));
      zip.on("entry", (entry) => {
        const name = entry.fileName;
        const allowed = name === "xl/workbook.xml" || name === "xl/_rels/workbook.xml.rels" ||
          name === "xl/sharedStrings.xml" || worksheet.test(name);
        if (++count > 2048 || (allowed && (length + entry.uncompressedSize > 4 * 1024 * 1024 || files.has(name)))) {
          zip.close();
          reject(new Error("Spreadsheet archive exceeds limit"));
        } else if (!allowed) zip.readEntry();
        else zip.openReadStream(entry, async (error, stream) => {
          try {
            if (error) throw error;
            const xml = await collectBytes(stream, 4 * 1024 * 1024 - length);
            length += xml.length;
            files.set(name, new TextDecoder("utf-8", { fatal: true }).decode(xml));
            zip.readEntry();
          } catch (error) { zip.close(); reject(error); }
        });
      });
      zip.readEntry();
    });
  });
}

function xmlParse(xml: string, onOpen: (name: string, attrs: Record<string, string>) => void,
  onClose: (name: string) => void = () => {}, onText: (text: string) => void = () => {}) {
  const parser = new SaxesParser();
  parser.on("doctype", () => { throw new Error("DOCTYPE is not supported"); });
  parser.on("opentag", (tag) => onOpen(tag.name.split(":").at(-1)!, tag.attributes));
  parser.on("closetag", (tag) => onClose(tag.name.split(":").at(-1)!));
  parser.on("text", onText);
  parser.write(xml).close();
}

export async function xlsxRows(bytes: Buffer) {
  const files = await spreadsheetXml(bytes);
  const workbook = files.get("xl/workbook.xml");
  const relationships = files.get("xl/_rels/workbook.xml.rels");
  if (!workbook || !relationships) throw new Error("Missing spreadsheet workbook");
  const sheets = new Map<string, string>();
  xmlParse(workbook, (name, attrs) => {
    if (name === "sheet" && attrs["r:id"] && attrs.name) sheets.set(attrs["r:id"], bounded(attrs.name));
  });
  if (!sheets.size || sheets.size > 20) throw new Error("Unsupported worksheet count");
  const targets = new Map<string, string>();
  xmlParse(relationships, (name, attrs) => {
    if (name === "Relationship" && attrs.Type?.endsWith("/worksheet") && attrs.TargetMode !== "External" && attrs.Target)
      targets.set(attrs.Id, attrs.Target.startsWith("/") ? attrs.Target.slice(1) : `xl/${attrs.Target}`);
  });

  const strings: string[] = [];
  const shared = files.get("xl/sharedStrings.xml");
  let activeText = false;
  let text = "";
  if (shared) xmlParse(shared, (name) => {
    if (name === "si") text = "";
    if (name === "t") activeText = true;
  }, (name) => {
    if (name === "t") activeText = false;
    if (name === "si") strings.push(bounded(text));
  }, (part) => { if (activeText) text += part; });

  const result = [];
  for (const [id, label] of sheets) {
    const target = targets.get(id);
    const xml = target && worksheet.test(target) ? files.get(target) : undefined;
    if (!xml) throw new Error("Missing worksheet");
    const rows = new Map<number, string[]>();
    let number = 0;
    let column = -1;
    let type = "";
    let value = "";
    let reading = false;
    xmlParse(xml, (name, attrs) => {
      if (name === "row") {
        number = attrs.r ? Number(attrs.r) : number + 1;
        if (!Number.isSafeInteger(number) || number < 1 || number > 1048576 || rows.size >= maxRows || rows.has(number))
          throw new Error("Invalid spreadsheet row");
        rows.set(number, []);
        column = -1;
      } else if (name === "c") {
        if (attrs.r) {
          const ref = /^([A-Z]{1,3})[0-9]+$/.exec(attrs.r);
          if (!ref) throw new Error("Invalid spreadsheet cell reference");
          column = [...ref[1]].reduce((acc, char) => acc * 26 + char.charCodeAt(0) - 64, 0) - 1;
        } else column++;
        if (column < 0 || column >= maxColumns) throw new Error("Spreadsheet has too many columns");
        value = "";
        type = attrs.t || "";
      } else if (name === "v" || (name === "t" && type === "inlineStr")) reading = true;
    }, (name) => {
      if (name === "v" || name === "t") reading = false;
      if (name === "c" && rows.has(number)) {
        const cell = value && type === "s" ? strings[Number(value)] : value;
        if (cell === undefined || type === "e") throw new Error("Unreadable worksheet cell");
        rows.get(number)![column] = bounded(cell);
      }
    }, (part) => { if (reading) value += part; });
    result.push(...describeRows(label, rows));
  }
  return result;
}
