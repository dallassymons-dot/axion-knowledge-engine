import { createServer } from "node:https";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";

const { createDocumentTransfer } = await import(pathToFileURL(
  process.env.AXION_FIXTURE_DASHBOARD + "/supabase/functions/_shared/document-transfer.mjs").href);
const { secret, transferSecret } = JSON.parse(readFileSync(process.env.AXION_FIXTURE_CONFIG, "utf8"));
const handle = createDocumentTransfer({ url: "http://127.0.0.1:49914", key: secret, secret: transferSecret });
createServer({
  key: readFileSync(process.env.AXION_FIXTURE_TLS_KEY), cert: readFileSync(process.env.NODE_EXTRA_CA_CERTS),
}, async (input, output) => {
  if (input.url === "/health") { output.writeHead(200).end(); return; }
  const abort = new AbortController();
  output.on("close", () => abort.abort());
  try {
    const response = await handle(new Request(new URL(input.url, "https://127.0.0.1:3210"), {
      headers: input.headers, method: input.method, signal: abort.signal,
      ...(input.method === "POST" ? { body: Readable.toWeb(input), duplex: "half" } : {}),
    }));
    output.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) await pipeline(Readable.fromWeb(response.body), output);
    else output.end();
  } catch {
    if (!output.headersSent) output.writeHead(502);
    output.end();
  }
}).listen(3210, "127.0.0.1");
