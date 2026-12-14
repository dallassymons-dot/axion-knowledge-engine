// Broker-only schema mirrored from Dashboard afde9c6. knowledge.v1 remains unchanged.
import { z } from "zod";

export const brokerV2Operations = ["retrieve-v2", "save-answer-v2", "context"] as const;
const operation = z.enum(brokerV2Operations);
const uuid = z.uuid();
const text = (limit:number) => z.string().trim().min(1).max(limit);
const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const date = z.iso.datetime({offset:true});

export const requestedBrokerCapabilities = z.array(text(80)).max(8);
export type BrokerV2Operation = z.infer<typeof operation>;
export function isBrokerV2Operation(value:string):value is BrokerV2Operation {
  return operation.safeParse(value).success;
}

const citation = z.strictObject({
  passageId:uuid,documentId:uuid,versionId:uuid,pageNumber:z.int().positive().nullable(),
});
const evidence = citation.extend({quote:z.string().min(1).max(1800)});
const claim = z.strictObject({
  id:identifier,product:text(120),attribute:text(120),value:text(360),unit:text(40).nullable(),
  currency:z.string().regex(/^[A-Z]{3}$/).nullable(),
  qualifiers:z.record(z.string().regex(/^[\p{L}\p{N} _-]{1,60}$/u),text(240))
    .refine((record)=>Object.keys(record).length<=12),
  evidence:z.array(evidence).min(1).max(5),
});
const calculation = z.strictObject({
  method:z.enum(["total","difference","percentage","conversion"]),operandClaimIds:z.array(identifier).min(1).max(2),
  quantity:z.int().positive().max(100000).nullable(),result:z.string().regex(/^-?[0-9]{1,18}(?:\.[0-9]{1,12})?$/),unit:text(40),
});
export const answerDetails = z.strictObject({
  claims:z.array(claim).max(20),calculations:z.array(calculation).max(5),
  missing:z.array(z.strictObject({product:text(120).nullable(),attribute:text(120),reason:z.enum([
    "missing_evidence","ambiguous_product","missing_context","incompatible_inputs",
  ])})).max(20),issueId:uuid.optional(),
});
export type AnswerDetails = z.infer<typeof answerDetails>;

const requests = {
  "retrieve-v2": z.strictObject({
    query:text(4000),limit:z.int().min(1).max(20),
    filters:z.strictObject({categoryIds:z.array(uuid).max(8).optional(),effectiveAt:date.optional(),
      sourceKinds:z.array(text(80)).max(8).optional()}).optional(),
  }),
  "save-answer-v2":z.strictObject({
    conversationId:uuid,state:z.enum(["verified","source_backed","partially_answered","conflicting_information",
      "unable_to_verify","awaiting_expert"]),answer:text(16000).nullable(),citations:z.array(citation).max(20),
    trustedAnswerId:uuid.optional(),details:answerDetails,
  }),
  context:z.strictObject({conversationId:uuid,limit:z.int().min(1).max(4)}),
};
export const brokerV2Responses = {
  "retrieve-v2":z.strictObject({passages:z.array(citation.extend({
    excerpt:z.string().min(1).max(16000),metadata:z.strictObject({
      title:text(240),categoryId:uuid.nullable(),sourceKind:text(80).nullable(),
      effectiveAt:date.nullable(),effectiveUntil:date.nullable(),authority:z.enum(["approved","standard","unknown"]),
      sheet:text(120).nullable(),row:z.int().positive().nullable(),
    }),
  })).max(20)}),
  "save-answer-v2":z.strictObject({messageId:uuid}),
  context:z.strictObject({turns:z.array(z.strictObject({
    userMessageId:uuid,userQuestion:text(4000),sourceRefs:z.array(citation.omit({pageNumber:true})).max(8),
  })).max(4)}),
};

export function parseBrokerV2Request<T extends BrokerV2Operation>(route:T, body:unknown) {
  return requests[route].parse(body) as z.infer<(typeof requests)[T]>;
}
export function parseBrokerV2Response<T extends BrokerV2Operation>(route:T, body:unknown) {
  return brokerV2Responses[route].parse(body) as z.infer<(typeof brokerV2Responses)[T]>;
}

export type RetrievedEvidence = z.infer<typeof brokerV2Responses["retrieve-v2"]>["passages"][number];
