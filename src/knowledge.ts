import { z } from "zod";
import { citation } from "./contract.ts";
import { excerpt, processingError, type Broker } from "./broker.ts";
import { Fault, type KnowledgeRequest } from "./security.ts";
import { ingest } from "./ingestion.ts";
import { exactProductEvidence, priceEvidence } from "./product-evidence.ts";

const jobStatus = z.discriminatedUnion("status", [
  z.strictObject({ jobId: z.uuid(), status: z.enum(["queued", "processing", "succeeded"]) }),
  z.strictObject({ jobId: z.uuid(), status: z.literal("failed"), errorCode: processingError }),
]);
const trustedMatch = z.strictObject({
  trustedAnswerId: z.uuid(),
  answer: z.string().trim().min(1).max(16000),
  citations: z.array(citation).max(20),
}).nullable();
const evidence = z.array(z.strictObject({
  passageId: z.uuid(), quote: z.string().trim().min(1).max(1800),
})).max(5);
const message = z.strictObject({ messageId: z.uuid() });
const review = z.strictObject({ issueId: z.uuid(), status: z.literal("open") });
const verified = z.strictObject({ answerId: z.uuid(), state: z.literal("verified") });

export async function runKnowledge(request: KnowledgeRequest, cap: string, broker: Broker) {
  const { payload, operation } = request;
  switch (operation) {
    case "ingest":
      return ingest(request, cap, broker);
    case "processing_status": {
      const result = await broker.call(cap, "status", payload, jobStatus);
      if (result.jobId !== (payload as { jobId: string }).jobId) throw new Fault("NOT_FOUND", 404);
      return result;
    }
    case "retrieve": {
      const { limit } = payload as { limit: number };
      return broker.call(cap, "retrieve", payload, z.strictObject({ passages: z.array(excerpt).max(limit) }));
    }
    case "answer":
      return answer(payload as { domain: string; question: string; conversationId: string }, cap, broker);
    case "escalate":
      return broker.call(cap, "escalate", payload, review);
    case "submit_trusted_answer":
      return broker.call(cap, "submit-trusted-answer", payload, verified);
    case "correct":
      return broker.call(cap, "correct", payload, review);
  }
}

async function answer(input: { domain: string; question: string; conversationId: string }, cap: string, broker: Broker) {
  const trusted = await broker.call(cap, "trusted-match", input, trustedMatch);
  if (trusted) {
    const result = { state: "verified", answer: trusted.answer, citations: trusted.citations } as const;
    const { messageId } = await broker.call(cap, "save-answer", {
      conversationId: input.conversationId, ...result, trustedAnswerId: trusted.trustedAnswerId,
    }, message);
    return { messageId, ...result };
  }

  const { passages } = await broker.call(cap, "retrieve", {
    domain: input.domain, query: input.question, limit: 8,
  }, z.strictObject({ passages: z.array(excerpt).max(8) }));
  if (new Set(passages.map(({ passageId }) => passageId)).size !== passages.length)
    throw new Fault("PROCESSING_FAILED", 502);
  const scoped = exactProductEvidence(input.question, passages);
  const byId = new Map(scoped.map((passage) => [passage.passageId, passage]));

  // The model proposes quotes. Only literal text from authorised passages enters the answer.
  const prices = priceEvidence(input.question, scoped);
  const quotes = prices?.quotes ?? (scoped.length ? await broker.call(cap, "select-evidence", {
    question: input.question, passages: scoped,
  }, evidence) : []);
  const citations = new Map<string, z.infer<typeof citation>>();
  const lines = new Set<string>();
  for (const quote of quotes) {
    const source = byId.get(quote.passageId);
    if (!source || !hasIntactQuote(source.excerpt, quote.quote)) continue;
    // The v1 broker verifies each paragraph against the original passage.
    for (const line of quote.quote.split("\n\n").map((part) => part.trim()).filter(Boolean)) lines.add(line);
    citations.set(source.passageId, citation.parse({
      passageId: source.passageId, documentId: source.documentId, versionId: source.versionId, pageNumber: source.pageNumber,
    }));
  }

  const result = {
    state: lines.size ? (prices?.conflicting ? "conflicting_information" : "source_backed") : "unable_to_verify",
    answer: lines.size ? [...lines].join("\n\n") : null,
    citations: [...citations.values()],
  };
  const { messageId } = await broker.call(cap, "save-answer", { conversationId: input.conversationId, ...result }, message);
  return { messageId, ...result };
}

function hasIntactQuote(excerpt: string, quote: string) {
  // A literal substring can still change a specification, such as "42" inside "0420".
  const token = /[\p{L}\p{N}_.-]/u;
  let start = excerpt.indexOf(quote);
  while (start !== -1) {
    const end = start + quote.length;
    const cutsStart = token.test(quote[0]) && token.test(excerpt.charAt(start - 1));
    const cutsEnd = token.test(quote[quote.length - 1]) && token.test(excerpt.charAt(end));
    const endsAtPeriod = excerpt.charAt(end) === "." && !token.test(excerpt.charAt(end + 1));
    if (!cutsStart && (!cutsEnd || endsAtPeriod)) return true;
    start = excerpt.indexOf(quote, start + 1);
  }
  return false;
}
