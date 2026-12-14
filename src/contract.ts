import { z } from "zod";

export const knowledgeVersion = "knowledge.v1";
const uuid = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const domain = z.enum(["general", "technical", "financial", "commercial"]);
const answerState = z.enum([
  "verified", "source_backed", "partially_answered", "conflicting_information", "awaiting_expert", "unable_to_verify",
]);

const operations = {
  ingest: z.strictObject({ documentId: uuid, versionId: uuid, jobId: uuid, attempt: z.int().min(1).max(3) }),
  processing_status: z.strictObject({ jobId: uuid }),
  retrieve: z.strictObject({ domain, query: text(4000), limit: z.int().min(1).max(20) }),
  answer: z.strictObject({ domain, question: text(4000), conversationId: uuid }),
  escalate: z.strictObject({ messageId: uuid, categoryId: uuid, reason: text(2000) }),
  submit_trusted_answer: z.strictObject({
    categoryId: uuid, question: text(4000), answer: text(16000), documentId: uuid.optional(),
    reviewAt: z.iso.datetime().optional(), expiresAt: z.iso.datetime().optional(),
  }),
  correct: z.strictObject({ messageId: uuid, passageId: uuid.optional(), correction: text(4000) }),
};

export const citation = z.strictObject({
  passageId: uuid, documentId: uuid, versionId: uuid, pageNumber: z.int().positive().nullable(),
});
const processingState = z.enum(["queued", "processing", "succeeded", "failed"]);
const processingError = z.enum(["invalid_document", "unsupported_format", "provider_unavailable", "processing_failed"]);
const responses = {
  ingest: z.strictObject({ jobId: uuid, status: processingState }),
  processing_status: z.discriminatedUnion("status", [
    z.strictObject({ jobId: uuid, status: z.enum(["queued", "processing", "succeeded"]) }),
    z.strictObject({ jobId: uuid, status: z.literal("failed"), errorCode: processingError }),
  ]),
  retrieve: z.strictObject({ passages: z.array(citation.extend({ excerpt: text(16000) })).max(20) }),
  answer: z.strictObject({
    messageId: uuid, state: answerState, answer: text(16000).nullable(), citations: z.array(citation).max(20),
  }).refine((reply) => !["source_backed", "partially_answered", "conflicting_information"].includes(reply.state)
    || (reply.answer !== null && reply.citations.length > 0), "Answers with evidence require citations"),
  escalate: z.strictObject({ issueId: uuid, status: z.literal("open") }),
  submit_trusted_answer: z.strictObject({ answerId: uuid, state: z.literal("verified") }),
  correct: z.strictObject({ issueId: uuid, status: z.literal("open") }),
};

export const knowledgeError = z.strictObject({
  code: z.enum(["INVALID_REQUEST", "UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND", "CONFLICT",
    "RATE_LIMITED", "PROVIDER_UNAVAILABLE", "PROCESSING_FAILED", "UNSUPPORTED_VERSION"]),
  retryable: z.boolean(),
});

const operation = z.enum(["ingest", "processing_status", "retrieve", "answer", "escalate", "submit_trusted_answer", "correct"]);
const envelope = z.strictObject({
  version: z.literal(knowledgeVersion), requestId: uuid, workspaceId: uuid, operation,
});

// These parsers validate payloads. The transport must separately verify and bind the signed request.
export function parseKnowledgeRequest(input: unknown) {
  const request = envelope.extend({ payload: z.unknown() }).parse(input);
  return { ...request, payload: operations[request.operation].parse(request.payload) };
}

export function parseKnowledgeResponse(input: unknown, request: ReturnType<typeof parseKnowledgeRequest>) {
  const response = envelope.extend({ outcome: z.enum(["ok", "error"]), payload: z.unknown() }).parse(input);
  if (response.workspaceId !== request.workspaceId || response.requestId !== request.requestId ||
    response.operation !== request.operation) throw new Error("Knowledge response does not match its request");
  return { ...response, payload: response.outcome === "error" ? knowledgeError.parse(response.payload) : responses[response.operation].parse(response.payload) };
}

export const knowledgeSchemas = {
  envelope: z.toJSONSchema(envelope),
  requests: Object.fromEntries(Object.entries(operations).map(([key, schema]) => [key, z.toJSONSchema(schema)])),
  responses: Object.fromEntries(Object.entries(responses).map(([key, schema]) => [key, z.toJSONSchema(schema)])),
  error: z.toJSONSchema(knowledgeError),
};
