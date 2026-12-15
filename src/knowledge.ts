import { measured } from "./operations.ts";
import { z } from "zod";
import { citation } from "./contract.ts";
import { excerpt, processingError, type Broker, type BrokerCapability } from "./broker.ts";
import { Fault, type KnowledgeRequest } from "./security.ts";
import { ingest } from "./ingestion.ts";
import { assess, selectQuotes } from "./reasoning.ts";
import { attributesIn, understand, type Attribute } from "./query.ts";
import { resolveFollowUp } from "./conversation.ts";
import { brokerV2Responses, parseBrokerV2Request } from "./broker-v2.ts";
import { structuredAnswer } from "./structured-answer.ts";
import { needsRecommendationEvidence } from "./multimodal/constraints.ts";
import { liveRequirements, planBusiness } from "./business/plan.ts";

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

export const hybridAnswerLimit = 16;
export async function runKnowledge(request: KnowledgeRequest, cap: string, broker: Broker,
  capabilities: readonly BrokerCapability[] = [], answerLimit = hybridAnswerLimit, signal?: AbortSignal) {
  const { payload, operation } = request;
  if (signal && operation !== "ingest") {
    const admitted = broker;
    broker = { ...admitted, call(capability, route, input, schema) {
      signal.throwIfAborted();
      return admitted.call(capability, route, input, schema, signal);
    } };
  }
  switch (operation) {
    case "ingest":
      return ingest(request, cap, broker, capabilities, signal);
    case "processing_status": {
      const result = await broker.call(cap, "status", payload, jobStatus);
      if (result.jobId !== (payload as { jobId: string }).jobId) throw new Fault("NOT_FOUND", 404);
      return result;
    }
    case "retrieve": {
      const { limit, query } = payload as { limit: number; query: string };
      if (capabilities.includes("retrieve-v2")) {
        const { passages } = await retrieveHybrid(cap, broker, query, limit);
        // Metadata remains internal to the negotiated broker.
        return { passages: passages.map(({ metadata: _metadata, ...source }) => source) };
      }
      return broker.call(cap, "retrieve", payload, z.strictObject({ passages: z.array(excerpt).max(limit) }));
    }
    case "answer":
      return answer(payload as { domain: string; question: string; conversationId: string }, cap, broker, capabilities, answerLimit);
    case "escalate":
      return broker.call(cap, "escalate", payload, review);
    case "submit_trusted_answer":
      return broker.call(cap, "submit-trusted-answer", payload, verified);
    case "correct":
      return broker.call(cap, "correct", payload, review);
  }
}

async function retrieveHybrid(cap: string, broker: Broker, query: string, limit: number) {
  return measured("retrieve", () => broker.call(cap, "retrieve-v2", parseBrokerV2Request("retrieve-v2", { query, limit }),
    brokerV2Responses["retrieve-v2"].refine(({ passages }) => passages.length <= limit)));
}

async function answer(input: { domain: string; question: string; conversationId: string }, cap: string, broker: Broker,
  capabilities: readonly BrokerCapability[], answerLimit: number) {
  let query = understand(input.question);
  const initialPlan = planBusiness(input.question, query);
  const initialLive = liveRequirements(input.question, initialPlan);
  const recommendation = needsRecommendationEvidence(input.question);
  const trusted = recommendation || initialPlan.blocked || initialLive.length ? null : await measured("trusted", () => broker.call(cap, "trusted-match", input, trustedMatch));
  if (trusted) {
    const result = { state: "verified", answer: trusted.answer, citations: trusted.citations } as const;
    const { messageId } = await broker.call(cap, "save-answer", {
      conversationId: input.conversationId, ...result, trustedAnswerId: trusted.trustedAnswerId,
    }, message);
    return { messageId, ...result };
  }

  const hybrid = capabilities.includes("retrieve-v2");
  if (!recommendation && !initialPlan.blocked && query.followUp && hybrid && capabilities.includes("context")) {
    const { turns } = await broker.call(cap, "context", { conversationId: input.conversationId, limit: 4 }, brokerV2Responses.context);
    query = resolveFollowUp(query, turns.map(({ userQuestion }) => userQuestion));
  }
  const resolvedPlan = query.original === input.question ? initialPlan : planBusiness(query.original, query);
  const live = resolvedPlan === initialPlan ? initialLive : liveRequirements(query.original, resolvedPlan);
  const prohibited = new Set<Attribute>();
  if (live.some(({ field }) => field === "selling_price")) prohibited.add("price");
  if (live.some(({ source, field }) => source === "erp" && field !== "selling_price")) prohibited.add("availability");
  const offlineQuery = live.length ? { ...query, wanted: query.wanted.filter((field) => !prohibited.has(field)),
    calculation: prohibited.has("price") ? undefined : query.calculation } : query;
  const { passages } = recommendation || resolvedPlan.blocked || (live.length && !offlineQuery.wanted.length) ||
    query.followUp || (query.family && !query.products.length) ? { passages: [] } :
    hybrid ? await retrieveHybrid(cap, broker, query.original, answerLimit) :
    await broker.call(cap, "retrieve", { domain: input.domain, query: input.question, limit: 8 },
      z.strictObject({ passages: z.array(excerpt).max(8) }));
  if (new Set(passages.map(({ passageId }) => passageId)).size !== passages.length)
    throw new Fault("PROCESSING_FAILED", 502);
  const safePassages = live.length ? passages.filter(({ excerpt }) =>
    !attributesIn(excerpt).some((attribute) => prohibited.has(attribute))) : passages;
  const assessment = assess(offlineQuery, safePassages);
  if (live.length && assessment.state !== "conflicting_information") {
    assessment.missing.push(...live.map(({ source, field }) => `live ${source.toUpperCase()} ${field.replaceAll("_", " ")} (integration unavailable)`));
    if (assessment.facts.length) assessment.state = "partially_answered";
  }
  if (recommendation) assessment.missing = ["complete constraint and authorised candidate evidence"];
  if (resolvedPlan.blocked) assessment.missing = ["authorised read-only evidence"];
  const byId = new Map(assessment.candidates.map((passage) => [passage.passageId, passage]));
  const mayUseProposals = !live.length && !query.family && !query.followUp && assessment.candidates.some(({ excerpt }) => !/^Sheet .+? · Row \d+ · /u.test(excerpt)) && !query.scope &&
    (assessment.state === "unable_to_verify" || (assessment.state === "partially_answered" && !assessment.query.calculation));
  const proposals = mayUseProposals ? await measured("provider", () => broker.call(cap, "select-evidence", {
    question: input.question, passages: assessment.candidates,
  }, evidence)) : [];
  const quotes = selectQuotes(assessment, proposals);
  const citations = new Map<string, z.infer<typeof citation>>();
  const lines = new Set<string>();
  for (const quote of quotes) {
    const source = byId.get(quote.passageId);
    if (!source || !source.excerpt.includes(quote.quote)) continue;
    // The v1 broker verifies each paragraph against the original passage.
    for (const line of quote.quote.split("\n\n").map((part) => part.trim()).filter(Boolean)) lines.add(line);
    citations.set(source.passageId, citation.parse({
      passageId: source.passageId, documentId: source.documentId, versionId: source.versionId, pageNumber: source.pageNumber,
    }));
  }

  if (capabilities.includes("save-answer-v2")) {
    const save = structuredAnswer(input.conversationId, assessment, [...lines]);
    if (save) {
      const { messageId } = await broker.call(cap, "save-answer-v2", save, brokerV2Responses["save-answer-v2"]);
      return { messageId, state: save.state, answer: save.answer, citations: save.citations };
    }
  }
  const result = {
    state: lines.size ? (assessment.state === "conflicting_information" ? "conflicting_information" : "source_backed") : "unable_to_verify",
    answer: lines.size ? [...lines].join("\n\n") : null,
    citations: [...citations.values()],
  };
  const { messageId } = await broker.call(cap, "save-answer", { conversationId: input.conversationId, ...result }, message);
  return { messageId, ...result };
}
