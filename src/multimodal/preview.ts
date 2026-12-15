import { open } from "node:fs/promises";
import { z } from "zod";
import { inspectPdf } from "../extraction.ts";
import { authoriseAttachment, scopeSchema, selectProvider } from "./authorisation.ts";
import { observeImage, type OcrOptions } from "./ocr.ts";
import { assistPhoto, authorisedVision } from "./identification.ts";
import { interpretTranscript } from "./voice.ts";
import { evaluateConstraints } from "./constraints.ts";
import { validateResearch } from "./research.ts";
import { documentLimit } from "../broker.ts";

const optionsSchema = z.strictObject({
  language: z.enum(["eng", "deu", "eng+deu"]).default("eng"),
  dataDirectory: z.string().max(500).optional(),
});
const manifest = z.strictObject({
  version: z.literal("multimodal-preview.v1"), scope: scopeSchema, asOf: z.iso.datetime({ offset: true }),
  mode: z.enum(["document", "photo", "diagram", "transcript", "constraints", "research"]),
  catalogue: z.array(z.unknown()).max(60).default([]), attachment: z.unknown().optional(),
  question: z.string().max(2500).optional(), transcript: z.unknown().optional(),
  vision: z.strictObject({ grant: z.unknown(), observation: z.unknown(), grantId: z.string().max(120) }).optional(),
  external: z.strictObject({ grant: z.unknown(), product: z.string().max(80), results: z.array(z.unknown()).max(3) }).optional(),
});

async function readBounded(path: string, limit: number) {
  const handle = await open(path, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error("Input is outside the byte limit");
    // Read only one byte beyond the measured size to reject files that change while reading.
    const content = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < content.length) {
      const { bytesRead } = await handle.read(content, offset, content.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new Error("Input changed during reading");
    return content.subarray(0, offset);
  } finally { await handle.close(); }
}

export async function previewMultimodal(input: unknown, bytes?: Buffer, options: OcrOptions = { language: "eng" },
  signal: AbortSignal = AbortSignal.timeout(30000)) {
  signal.throwIfAborted();
  const job = manifest.parse(input);
  const { mode, scope, catalogue } = job;
  const now = Date.parse(job.asOf);
  const offline = { mode: "offline_preview" as const, inputType: mode, workspaceId: scope.workspaceId };
  if (mode === "transcript") return { ...offline, result: interpretTranscript(scope, job.transcript, catalogue, now) };
  if (mode === "constraints") return { ...offline, result: evaluateConstraints(scope, catalogue, job.question ?? "") };
  if (mode === "research") {
    const request = job.external;
    const results = request?.results.flatMap((row) => {
      const evidence = validateResearch(scope, request.grant, request.product, row, now);
      return evidence ? [evidence] : [];
    }) ?? [];
    return { ...offline, results, status: results.length ? "observed" : "unavailable" };
  }
  const attachment = bytes && authoriseAttachment(job.attachment, scope, bytes, now, mode === "document" ? "ingestion" : "question");
  if (!bytes || !attachment) return { ...offline, status: "denied" };
  const source = { attachmentId: attachment.attachmentId, versionId: attachment.versionId, digest: attachment.digest,
    contentType: attachment.mime, receivedAt: attachment.receivedAt, processedAt: job.asOf, purpose: attachment.purpose };
  if (mode === "document") {
    if (attachment.mime !== "application/pdf") return { ...offline, source, status: "unsupported_format" };
    return { ...offline, source, result: await inspectPdf(bytes, signal, options),
      limitations: ["OCR pages remain observations pending independent verification"] };
  }
  if (attachment.mime === "application/pdf") return { ...offline, source, status: "unsupported_format" };
  const observation = await observeImage(bytes, attachment.mime, {
    type: mode === "diagram" ? "technical_diagram" : "product_image", pageNumber: null,
  }, signal, options);
  const selected = job.vision && selectProvider(scope, {
    grantId: job.vision.grantId, data: "approved_attachment", capability: "vision", bytes: bytes.length,
  }, [job.vision.grant], now);
  const vision = selected && authorisedVision(job.vision?.observation, attachment, selected, now);
  return { ...offline, source, observation, ...(vision ? { vision } : {}),
    assistance: assistPhoto(scope, job.question ?? "", catalogue, observation, vision),
    limitations: ["Visual observations cannot establish compatibility, equipment condition or safety"] };
}

if (import.meta.main) {
  try {
    const [flag, path, asset, ...rest] = process.argv.slice(2);
    if (flag !== "--dry-run" || !path || rest.length) throw new Error("Expected --dry-run with a manifest and optional local asset");
    const input = JSON.parse((await readBounded(path, 1_048_576)).toString("utf8"));
    const options = optionsSchema.parse({ language: process.env.AXION_OCR_LANGUAGE, dataDirectory: process.env.AXION_OCR_TESSDATA });
    console.log(JSON.stringify(await previewMultimodal(input, asset ? await readBounded(asset, documentLimit) : undefined, options), null, 2));
  } catch {
    console.error("Multimodal preview failed. Check the manifest, asset and OCR environment.");
    process.exitCode = 1;
  }
}
