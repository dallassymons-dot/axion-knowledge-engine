import { createHash } from "node:crypto";
import { measured, operationLimit } from "./operations.ts";
import { Fault } from "./security.ts";
import { Worker } from "node:worker_threads";
import { InvalidDocument, processingError } from "./broker.ts";
import { observeImage, type OcrOptions, type OcrPage } from "./multimodal/ocr.ts";

export type Passage = { body: string; pageNumber: number | null };
type DocumentInspection = {
  passages: Passage[];
  pages: Array<{ pageNumber: number; method: "embedded_text" | "empty" } | OcrPage>;
};
export const extractionWorkerLimit = operationLimit("AXION_MAX_EXTRACTION_WORKERS", 4);
const inspectionLimit = operationLimit("AXION_MAX_OCR_INSPECTIONS", 2);
let workers = 0;
let inspections = 0;

type WorkerReply =
  { passages: Passage[]; pages: DocumentInspection["pages"] } |
  { error: unknown } |
  { image: Uint8Array; pageNumber: number; dpi: number; renderMs: number };

function extract(bytes: Buffer, mime: string, signal: AbortSignal, ocr?: OcrOptions, move = false): Promise<DocumentInspection> {
  signal.throwIfAborted();
  if (workers >= extractionWorkerLimit || (ocr && inspections >= inspectionLimit)) throw new Fault("RATE_LIMITED", 429, true);
  return new Promise((resolve, reject) => {
    const owned = move && bytes.byteOffset === 0 && bytes.buffer.byteLength === bytes.byteLength && bytes.buffer instanceof ArrayBuffer;
    const worker = new Worker(new URL("./extract-worker.ts", import.meta.url), {
      workerData: { bytes, mime, inspect: Boolean(ocr) },
      transferList: owned ? [bytes.buffer as ArrayBuffer] : [],
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 192 },
    });
    workers++;
    if (ocr) inspections++;
    const cleanup = new AbortController();
    const deadline = AbortSignal.any([signal, cleanup.signal, AbortSignal.timeout(30000)]);
    const inspected = new Map<string, OcrPage>();
    let pendingOcr: Promise<void> | undefined;
    let finished = false;
    const abort = () => finish(() => reject(signal.aborted ? signal.reason : new InvalidDocument("invalid_document")));
    function finish(action: () => void) {
      if (finished) return;
      finished = true;
      deadline.removeEventListener("abort", abort);
      cleanup.abort();
      void Promise.allSettled([worker.terminate(), pendingOcr]).then(() => {
        workers--;
        if (ocr) inspections--;
        action();
      });
    }
    deadline.addEventListener("abort", abort, { once: true });
    worker.on("message", (result: WorkerReply) => {
      if ("image" in result && ocr) {
        const { image, pageNumber, dpi, renderMs } = result;
        const bytes = Buffer.from(image.buffer, image.byteOffset, image.byteLength);
        const key = createHash("sha256").update(bytes).update(String(dpi)).digest("hex");
        const previous = inspected.get(key);
        if (previous) {
          worker.postMessage({ ...previous, pageNumber, renderMs, ocrMs: 0, reused: true });
          return;
        }
        pendingOcr = measured("ocr", () => observeImage(bytes, "image/png", { pageNumber, type: "scanned_page" }, deadline, ocr, dpi))
          .then((page) => {
            if (finished) return;
            if ((page.status === "observed" || page.status === "unreadable") && inspected.size < 6) inspected.set(key, page);
            worker.postMessage({ ...page, renderMs, reused: false });
          }, () => {
            if (!finished) worker.postMessage({ pageNumber, type: "scanned_page", method: "local_tesseract", status: "unavailable", lines: [] });
          });
      } else if ("passages" in result) finish(() => resolve(result));
      else finish(() => reject(new InvalidDocument(
        "error" in result ? processingError.safeParse(result.error).data ?? "invalid_document" : "invalid_document")));
    });
    worker.once("error", () => finish(() => reject(new InvalidDocument("invalid_document"))));
    worker.once("exit", () => finish(() => reject(new InvalidDocument("invalid_document"))));
  });
}

export async function extractDocument(bytes: Buffer, mime: string, signal: AbortSignal, move = false): Promise<Passage[]> {
  return (await extract(bytes, mime, signal, undefined, move)).passages;
}

export function inspectPdf(bytes: Buffer, signal: AbortSignal, options: OcrOptions) {
  return extract(bytes, "application/pdf", signal, options);
}
