import { createReadStream } from "node:fs";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { collectBytes } from "../security.ts";
import { policySchema, scopeSchema } from "./evidence.ts";
import { readBusiness } from "./read.ts";

const inputSchema = z.strictObject({
  version: z.literal("business-preview.v1"), question: z.string().trim().min(1).max(4000),
  asOf: z.iso.datetime({ offset: true }), grant: scopeSchema, policy: policySchema.optional(),
  responses: z.record(z.string().regex(/^read-[1-6]$/u), z.unknown()),
});

export async function businessPreview(input: unknown) {
  const snapshot = inputSchema.parse(input);
  const result = await readBusiness(snapshot.question, snapshot.grant,
    async ({ id }) => snapshot.responses[id] ?? { status: "unavailable" },
    { asOf: Date.parse(snapshot.asOf), policy: snapshot.policy });
  return { mode: "offline_preview", ...result };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4 || process.argv[2] !== "--dry-run") throw new Error("Pass --dry-run and a local business-preview snapshot");
  try {
    const bytes = await collectBytes(createReadStream(process.argv[3]), 1024 * 1024);
    const input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    process.stdout.write(JSON.stringify(await businessPreview(input), null, 2) + "\n");
  } catch {
    process.stderr.write("Could not read a valid business-preview.v1 snapshot within 1 MiB.\n");
    process.exitCode = 1;
  }
}
