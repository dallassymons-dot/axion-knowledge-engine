import { readFile } from "node:fs/promises";
import { z } from "zod";
import { includesClaim } from "./scoring.ts";
import { questions } from "./benchmark.ts";
import { parseKnowledgeRequest, parseKnowledgeResponse } from "../src/contract.ts";
import { collectBytes } from "../src/security.ts";

const manifest = z.strictObject({
  origin: z.url(),
  model: z.string().trim().min(1).max(160),
  // The existing v1 response has no provider usage fields. This limit must be enforced by the Hub.
  hubEnforcedTokenBudget: z.int().positive().max(100000),
  maximumRequests: z.int().min(1).max(10),
  requests: z.array(z.strictObject({
    case: z.string().min(1).max(160),
    raw: z.string().min(1).max(16384),
    assertion: z.string().min(32).max(12000),
    expectedCitations: z.array(z.strictObject({ documentId: z.uuid(), versionId: z.uuid(), passageId: z.uuid() })).max(20),
  })).min(1).max(10),
});

if (process.argv.length !== 4 || process.argv[2] !== "--enable-live")
  throw new Error("Live evaluation is disabled. Pass --enable-live and an approved, short-lived Hub manifest.");
const input = manifest.safeParse(JSON.parse(await readFile(process.argv[3], "utf8")));
if (!input.success) throw new Error("Invalid live evaluation manifest");
const plan = input.data;
const origin = new URL(plan.origin);
if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash)
  throw new Error("An approved HTTPS engine origin is required");
if (plan.requests.length > plan.maximumRequests) throw new Error("Live evaluation request limit exceeded");
const validated = plan.requests.map((entry) => {
  const expected = questions.find(({ name }) => name === entry.case);
  const request = parseKnowledgeRequest(JSON.parse(entry.raw));
  const question = (request.payload as { question?: string }).question;
  if (!expected || request.operation !== "answer" || question !== expected.question || entry.expectedCitations.length !== expected.sources.length)
    throw new Error("Manifest does not match the benchmark case and its mapped evidence");
  return { entry, expected, request };
});
if (new Set(validated.map(({ request }) => request.requestId)).size !== validated.length)
  throw new Error("Live evaluation requests must have unique IDs");

const results = [];
for (const { entry, expected, request } of validated) {
  try {
    const response = await fetch(new URL("/v1/knowledge", origin), {
      method: "POST", body: entry.raw, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(70000),
      headers: { Authorization: `Bearer ${entry.assertion}`, "Content-Type": "application/json" },
    });
    const raw = await collectBytes(response.body, 512000);
    const result = parseKnowledgeResponse(JSON.parse(raw.toString("utf8")), request);
    if (!response.ok || result.outcome !== "ok") {
      results.push({ case: entry.case, status: response.status, outcome: "request failed" });
      if ([401, 403, 429, 503].includes(response.status)) break;
      continue;
    }
    const payload = result.payload as { state: string; answer: string | null; citations: typeof entry.expectedCitations };
    const match = (source: typeof entry.expectedCitations[number], cite: typeof source) =>
      cite.documentId === source.documentId && cite.versionId === source.versionId && cite.passageId === source.passageId;
    const answer = payload.answer ?? "";
    results.push({ case: entry.case, state: payload.state, expectedState: expected.state,
      expectedConditions: expected.required.every((claim) => includesClaim(answer, claim)),
      forbiddenClaims: expected.forbidden.some((claim) => includesClaim(answer, claim)),
      citationCoverage: entry.expectedCitations.filter((source) => payload.citations.some((cite) => match(source, cite))).length,
      expectedCitations: entry.expectedCitations.length,
      unlistedCitations: payload.citations.filter((cite) => !entry.expectedCitations.some((source) => match(source, cite))).length });
  } catch {
    results.push({ case: entry.case, outcome: "transport or schema failure" });
    break;
  }
}
console.log(JSON.stringify({ type: "live engine over authorised Hub broker", declaredModel: plan.model,
  requestsAttempted: results.length, maximumRequests: plan.maximumRequests, declaredHubTokenBudget: plan.hubEnforcedTokenBudget,
  observedTokenUsage: null, results }, null, 2));
