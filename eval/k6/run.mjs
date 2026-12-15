import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { availableParallelism, cpus, totalmem } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";

const mode = process.argv[2];
const root = resolve(process.env.AXION_BENCH_ENGINE ?? ".");
const load = (file) => import(pathToFileURL(resolve(root, file)).href);
const id = (n) => `17fb22ea-0043-4e17-8c5a-${String(n).padStart(12, "0")}`;
const question = "What is the inlet diameter and voltage of AQ/620?";
const operations = [];
const sleeps = (ms) => new Promise((done) => setTimeout(done, ms));
const sizes = [5000, 50000, 250000];
const cgroup = (path) => readFile(path, "utf8").then((s) => s.trim(), () => null);
const metrics = {
  node: process.version, os: process.platform, arch: process.arch, cpu: cpus()[0]?.model,
  allowedThreads: availableParallelism(), cpuQuota: await cgroup("/sys/fs/cgroup/cpu.max"),
  memoryLimit: await cgroup("/sys/fs/cgroup/memory.max"), hostMemoryBytes: totalmem(),
};
const rounded = (n) => Number(n.toFixed(2));
async function measure(action, { samples, concurrency, warm = 0 }) {
  for (let i = 0; i < warm; i++) await action(i);
  operations.length = 0;
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  const prefix = process.cpuUsage();
  const start = performance.now();
  const times = [], status = {};
  let next = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < samples) {
      const index = next++, began = performance.now();
      const result = await action(index);
      status[result] = (status[result] ?? 0) + 1;
      times.push(performance.now() - began);
    }
  }));
  const cpu = process.cpuUsage(prefix);
  const wall = performance.now() - start;
  loop.disable();
  times.sort((a, b) => a - b);
  const p = (q) => rounded(times[Math.ceil(q * times.length) - 1]);
  return { samples, concurrency, warm, status, medianMs: p(.5), p95Ms: samples >= 20 ? p(.95) : null,
    p99Ms: samples >= 100 ? p(.99) : null, wallMs: rounded(wall), perSecond: rounded(samples * 1000 / wall),
    cpuMs: rounded((cpu.user + cpu.system) / 1000), nodePeakRssMiB: rounded(process.resourceUsage().maxRSS / 1024),
    eventLoopP95Ms: loop.count ? rounded(loop.percentile(95) / 1e6) : null,
    routes: Object.fromEntries([...new Set(operations.map(([route]) => route))].map((route) => {
      const calls = operations.filter(([name]) => route === name);
      return [route, { calls: calls.length, inputBytes: calls.reduce((sum, [, bytes]) => sum + bytes, 0) }];
    })) };
}

const createEvidence = (tenant, index) => ({
  passageId: id(1_000_000 + index), documentId: id(500_000 + Math.floor(index / 50)), versionId: id(2_000_000 + Math.floor(index / 50)),
  excerpt: index % 3 === 0 ? "Model: AQ/620 | Voltage: 230 V | Inlet: 38 mm | Condition: dry operation"
    : `Model: AQ/${700 + index} | Voltage: 400 V | Inlet: 42 mm | Condition: wet operation | Notes: ${"industrial cartridge and documented connector ".repeat(25)}`,
  pageNumber: 4, metadata: { title: `Catalogue ${tenant}`, categoryId: null, sourceKind: "manual", authority: "standard",
    effectiveAt: null, effectiveUntil: null, sheet: null, row: null },
});

const rows = (tenant, index) => Array.from({ length: 16 }, (_, i) => createEvidence(tenant, index + i));
let result;
if (mode === "extract") {
  const { extractDocument } = await load("src/extraction.ts");
  const formats = [
    ["procedure.pdf", "application/pdf"],
    ["procedure.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["distribution.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ["alder-price-list.csv", "text/csv"],
    ["alder-ax-manual.md", "text/markdown"],
    ["alder-ax-manual.md", "text/plain"],
  ];
  result = {};
  for (const [file, mime] of formats) {
    const bytes = await readFile("tests/fixtures/" + file);
    result[mime] = await measure(async () => (await extractDocument(bytes, mime, AbortSignal.timeout(30000))).length ? "extracted" : "empty",
      { samples: 4, concurrency: 1, warm: 1 });
  }
} else if (mode === "answer") {
  const { assess } = await load("src/reasoning.ts");
  const test = Array.from({ length: 48 }, (_, index) => rows(0, index * 16));
  result = await measure((i) => assess(question, test[i % test.length]).state, { samples: 2400, concurrency: 1, warm: 240 });
} else if (mode === "http" || mode === "mixed") {
  const { knowledgeServer } = await load("src/server.ts");
  const { verifyAssertions } = await load("src/security.ts");
  const { generateKeyPairSync, createHash } = await import("node:crypto");
  const { SignJWT } = await load("node_modules/jose/dist/webapi/index.js");
  const keys = generateKeyPairSync("ed25519");
  const verify = verifyAssertions("load-fixture", { load: keys.publicKey.export({ type: "spki", format: "pem" }).toString() });
  // Prebuilt shortlists represent a scoped index. PostgreSQL retrieval is measured separately.
  const workspaces = [id(1), id(2), id(3)];
  const dataset = workspaces.map((tenant, i) => Array.from({ length: 32 }, (_, j) => rows(tenant, i * 300000 + j * 16)));
  const wireDelay = Number(process.env.AXION_BENCH_DELAY_MS ?? 8);
  const jobs = new Map();
  const vector = Array(1536).fill(0.000123456);
  const broker = {
    async admit(_token, raw) {
      const { workspaceId, operation, payload } = JSON.parse(raw);
      if (!workspaces.includes(workspaceId)) throw Error("Unrecognised benchmark tenant");
      operations.push(["admit", raw.length]);
      await sleeps(wireDelay);
      const capability = `${workspaceId}:${payload.conversationId?.slice(-2) ?? "0"}:${payload.jobId ?? ""}`;
      if (operation === "ingest") jobs.set(payload.jobId, { ...payload, workspaceId, lease: id(8000), heartbeatMs: 20000 });
      return { kind: "accepted", capability, capabilities: operation === "answer" ? ["retrieve-v2", "save-answer-v2"] : [] };
    },
    async call(cap, route, input, schema) {
      operations.push([route, Buffer.byteLength(JSON.stringify(input))]);
      await sleeps(wireDelay);
      if (route === "trusted-match") return null;
      if (route === "retrieve-v2") {
        const [tenant, i] = cap.split(":");
        return schema.parse({ passages: dataset[workspaces.indexOf(tenant)][Number(i) % 32] });
      }
      if (route === "save-answer-v2") return { messageId: id(999) };
      if (route === "claim") return schema.parse(jobs.get(cap.split(":")[2]));
      if (route === "embed") return schema.parse({ model: "fixture", vectors: input.inputs.map(() => vector) });
      if (route === "heartbeat") return { ok: true };
      if (route === "complete") return schema.parse({ jobId: cap.split(":")[2], status: "succeeded" });
      if (route === "settle") { if (cap.split(":")[2]) jobs.delete(cap.split(":")[2]); return { ok: true }; }
      throw Error(`Unexpected route: ${route}`);
    },
    async document() { await sleeps(wireDelay); return { mime: "text/plain", bytes: Buffer.from("Approved fictional product catalogue") }; },
  };
  const server = knowledgeServer(verify, broker);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const rounds = [];
  try {
    for (const concurrency of mode === "mixed" ? [5, 10, 25] : [1, 5, 10, 25]) {
      rounds.push(await measure(async (i) => {
        const workspaceId = workspaces[i % workspaces.length], requestId = randomUUID();
        const operation = mode === "mixed" && i % 5 === 0 ? "ingest" : "answer";
        const payload = operation === "answer" ? { domain: "technical", question, conversationId: id(1000 + i % 32) } :
          { jobId: randomUUID(), documentId: randomUUID(), versionId: randomUUID(), attempt: 1 };
        const body = JSON.stringify({ version: "knowledge.v1", workspaceId, operation, requestId, payload });
        const token = await new SignJWT({ sid: id(10 + i % 50), workspaceId, operation, requestId,
          bodySha256: createHash("sha256").update(body).digest("hex") }).setProtectedHeader({ alg: "EdDSA", kid: "load" })
          .setIssuer("load-fixture").setAudience("axion-knowledge-engine").setSubject(id(70 + i % 50))
          .setIssuedAt().setExpirationTime("2m").setJti(randomUUID()).sign(keys.privateKey);
        const reply = await fetch(origin + "/v1/knowledge", { method: "POST", headers: {
          "content-type": "application/json", authorization: "Bearer " + token,
        }, body });
        const value = await reply.json();
        if (reply.ok && (operation === "answer" ? value.payload.state !== "source_backed" : value.payload.status !== "succeeded"))
          throw Error("Successful request changed its expected result");
        return mode === "mixed" ? `${operation}-${reply.status}` : reply.status;
      }, { samples: 160, concurrency, warm: 10 }));
    }
  } finally { await new Promise((done) => server.close(done)); }
  result = { wireDelay, profile: mode === "mixed" ? "80% answers and 20% small text ingestions" : "answers only",
    fictionalCorpusScenarios: sizes, activeShortlistsPerWorkspace: 32, rounds };
} else if (mode === "ingest") {
  const { ingest } = await load("src/ingestion.ts");
  const lease = { lease: id(1), workspaceId: id(2), jobId: id(3), documentId: id(4), versionId: id(5), attempt: 1, heartbeatMs: 20000 };
  const vector = Array(1536).fill(0.000123456);
  const routeResult = { jobId: lease.jobId, status: "succeeded" };
  const broker = {
    ownsDocumentBuffer: true,
    async document() { return { bytes: await readFile(process.env.AXION_BENCH_WORKBOOK),
      mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }; },
    async call(_cap, route, input, schema) {
      operations.push([route, Buffer.byteLength(JSON.stringify(input))]);
      if (route === "claim") return schema.parse(lease);
      if (route === "heartbeat") return { ok: true };
      if (route === "embed") {
        await sleeps(2);
        return schema.parse({ model: "fixture-1536", vectors: input.inputs.map(() => vector) });
      }
      if (route === "stage-publication") return schema.parse({ ok: true, index: input.index });
      if (route === "complete-staged" && input.passageCount === 237) return schema.parse(routeResult);
      throw Error(`Unexpected route: ${route}`);
    },
  };
  result = await measure(async () => (await ingest({ workspaceId: lease.workspaceId, payload: lease }, "fixture", broker,
    ["leased-document", "stage-publication", "complete-staged"])).status, { samples: 10, concurrency: 1, warm: 1 });
} else if (mode === "ocr" || mode === "ocr-repeat") {
  const { inspectPdf } = await load("src/extraction.ts");
  const bytes = await readFile(mode === "ocr-repeat" ? process.env.AXION_BENCH_SCAN : "eval/fixtures/k5/mixed.pdf");
  const pages = mode === "ocr-repeat" ? 4 : 2;
  const stages = [];
  const concurrency = Number(process.env.AXION_BENCH_OCR_CONCURRENCY ?? 1);
  result = await measure(async () => {
    const doc = await inspectPdf(bytes, AbortSignal.timeout(30000), { language: "eng+deu", dataDirectory: process.env.AXION_OCR_TESSDATA });
    stages.push(...doc.pages.filter((page) => page.method === "local_tesseract").map(({ status, renderMs, ocrMs, reused }) =>
      ({ status, renderMs, ocrMs, reused })));
    return doc.pages.filter((page) => page.status === "observed").length === pages ? "observed" : "partial";
  }, { samples: mode === "ocr-repeat" ? 3 : concurrency === 1 ? 5 : 6, concurrency });
  result.renderMs = stages.reduce((sum, x) => sum + (x.renderMs ?? 0), 0) || null;
  result.ocrMs = stages.reduce((sum, x) => sum + (x.ocrMs ?? 0), 0) || null;
  result.reusedPages = stages.filter((x) => x.reused).length;
  result.ocrPageOutcomes = Object.fromEntries([...new Set(stages.map((x) => x.status))].map((status) =>
    [status, stages.filter((x) => x.status === status).length]));
} else throw Error("Expected answer, http, mixed, extract, ingest, ocr or ocr-repeat");
console.log(JSON.stringify({ mode, environment: metrics, ...result }, null, 2));
