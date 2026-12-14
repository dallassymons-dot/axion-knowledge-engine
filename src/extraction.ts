import { Worker } from "node:worker_threads";
import { InvalidDocument, processingError } from "./broker.ts";

export type Passage = { body: string; pageNumber: number | null };

export function extractDocument(bytes: Buffer, mime: string, signal: AbortSignal): Promise<Passage[]> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./extract-worker.ts", import.meta.url), {
      workerData: { bytes, mime },
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: 192 },
    });
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
    const abort = () => finish(() => reject(signal.aborted ? signal.reason : new InvalidDocument("invalid_document")));
    function finish(action: () => void) {
      deadline.removeEventListener("abort", abort);
      action();
      void worker.terminate();
    }
    deadline.addEventListener("abort", abort, { once: true });
    worker.once("message", (result) => finish(() => {
      if (result.passages) resolve(result.passages);
      else reject(new InvalidDocument(processingError.parse(result.error)));
    }));
    worker.once("error", () => finish(() => reject(new InvalidDocument("invalid_document"))));
    worker.once("exit", () => finish(() => reject(new InvalidDocument("invalid_document"))));
  });
}
