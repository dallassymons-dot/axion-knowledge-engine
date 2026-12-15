import { Worker } from "node:worker_threads";
import { InvalidDocument, processingError } from "./broker.ts";
import { observeImage, type OcrOptions, type OcrPage } from "./multimodal/ocr.ts";

export type Passage = { body: string; pageNumber: number | null };
type DocumentInspection = {
  passages: Passage[];
  pages: Array<{ pageNumber: number; method: "embedded_text" | "empty" } | OcrPage>;
};
type WorkerReply =
  { passages: Passage[]; pages: DocumentInspection["pages"] } |
  { error: unknown } |
  { image: Uint8Array; pageNumber: number; dpi: number };

function extract(bytes: Buffer, mime: string, signal: AbortSignal, ocr?: OcrOptions): Promise<DocumentInspection> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./extract-worker.ts", import.meta.url), {
      workerData: { bytes, mime, inspect: Boolean(ocr) },
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 192 },
    });
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
    let finished = false;
    const abort = () => finish(() => reject(signal.aborted ? signal.reason : new InvalidDocument("invalid_document")));
    function finish(action: () => void) {
      if (finished) return;
      finished = true;
      deadline.removeEventListener("abort", abort);
      action();
      void worker.terminate();
    }
    deadline.addEventListener("abort", abort, { once: true });
    worker.on("message", (result: WorkerReply) => {
      if ("image" in result && ocr) {
        const { pageNumber } = result;
        void observeImage(Buffer.from(result.image), "image/png", { pageNumber, type: "scanned_page" }, deadline, ocr, result.dpi)
          .then((page) => { if (!finished) worker.postMessage(page); }, () => {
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

export async function extractDocument(bytes: Buffer, mime: string, signal: AbortSignal): Promise<Passage[]> {
  return (await extract(bytes, mime, signal)).passages;
}

export function inspectPdf(bytes: Buffer, signal: AbortSignal, options: OcrOptions) {
  return extract(bytes, "application/pdf", signal, options);
}
