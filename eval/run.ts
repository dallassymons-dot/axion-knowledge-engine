import { existsSync, readFileSync } from "node:fs";
import { parseKnowledgeRequest } from "../src/contract.ts";
import { runKnowledge } from "../src/knowledge.ts";
import type { Broker, Excerpt } from "../src/broker.ts";
import { conversation, id, type Source } from "./benchmark.ts";
import * as original from "./benchmark.ts";
import * as generalisation from "./generalisation.ts";
import type { AnswerDetails, BrokerV2Operation } from "../src/broker-v2.ts";
import { includesClaim } from "./scoring.ts";

const stop = new Set("what is are the for of does this from which and in hat bei der die das ist wie von was welchen wert und".split(" "));
const terms = (value: string) => new Set((value.toLowerCase().match(/[\p{L}\d-]+/gu) ?? []).filter((word) => !stop.has(word)));
// Fixed lexical surrogate for the mock broker. It receives the question and visible corpus, never the labels.
function brokerRank(input: string, entries: Source[]) {
  const words = terms(input);
  const score = (entry: Source) => {
    const body = terms(entry.excerpt);
    const exact = [...words].some((word) => /[a-z]/.test(word) && /\d/.test(word) && body.has(word));
    return 10 * Number(exact) + [...words].filter((word) => body.has(word)).length;
  };
  return entries.toSorted((a, b) => score(b) - score(a) || a.key.localeCompare(b.key));
}
function excerpt(source: Source): Excerpt {
  const { passageId, documentId, versionId, pageNumber, excerpt } = source;
  return { passageId, documentId, versionId, pageNumber, excerpt };
}
const reasoningModule = new URL("../src/reasoning.ts", import.meta.url);
const assess: typeof import("../src/reasoning.ts").assess | undefined =
  existsSync(reasoningModule) ? (await import(reasoningModule.href)).assess : undefined;
const isGeneralisation = process.argv.includes("--generalisation");
const { questions, corpus, workspace } = isGeneralisation ? generalisation : original;
const replayPath = process.env.AXION_REPLAY;
const replayLimit = Number(process.env.AXION_REPLAY_LIMIT ?? 20);
if (![8, 12, 16, 20].includes(replayLimit)) throw new Error("Use a measured candidate limit");
const replay = replayPath ? new Map(readFileSync(replayPath, "utf8").trim().split("\n").map((line) => JSON.parse(line) as
  { case: string; limit: number; keys: string[] }).filter(({ limit }) => limit === replayLimit).map(({ case: label, keys }) => [label, keys])) : undefined;
const capabilities: readonly BrokerV2Operation[] = process.argv.includes("--retrieval-only") ? ["retrieve-v2"] :
  replay || isGeneralisation ? ["retrieve-v2", "save-answer-v2", "context"] : [];
const byKey = new Map(corpus.map((doc) => [doc.key, doc]));
const only = process.argv.includes("--development") ? "development" : process.argv.includes("--held-out") ? "held-out" : null;
const cases = questions.filter((question) => !only || question.split === only);
if (new Set(questions.map(({ question }) => question)).size !== questions.length) throw new Error("Duplicate benchmark question");
const sum = { retrievalQueries: 0, recall: 0, reciprocal: 0, rerankedReciprocal: 0, fact: 0, covered: 0, criticalCases: 0, critical: 0, cited: 0, invalid: 0,
  answerable: 0, answerableCovered: 0, exactAccepted: 0, correctIdentityAccepted: 0,
  answerableFacts: 0, calculationCases: 0, scopedCalcs: 0, oracleCalcs: 0,
  requiredCites: 0, coveredCites: 0, exactCases: 0, exact: 0, abstained: 0, shouldAbstain: 0, correctAbstain: 0,
  conflicts: 0, expectedConflicts: 0, correctConflicts: 0, leakage: 0, providers: 0, contextChars: 0 };
const failures: string[] = [];
const criticalFailures: { case: string; forbiddenClaim: boolean; expectedEvidenceAbsent: boolean }[] = [];
const times: number[] = [];
for (const [i, gold] of cases.entries()) {
  let candidates: Source[] = [];
  let details: AnswerDetails | undefined;
  const visible = corpus.filter((doc) => doc.tenant === workspace && doc.active && !doc.restricted);
  const byPassage = new Map(visible.map((doc) => [doc.passageId, doc]));
  const fixtureBroker: Broker = {
    async admit() { throw new Error("Fixture starts at a scoped broker capability"); },
    async document() { throw new Error("No document stream in answer evaluation"); },
    async call(_cap, route, input, schema) {
      let value: unknown;
      if (route === "retrieve" || route === "retrieve-v2") {
        const { query, limit } = input as { query: string; limit: number };
        sum.providers++;
        sum.contextChars += query.length;
        if (replay) {
          const keys = replay.get(gold.name);
          if (!keys) throw new Error(`Missing replay result for ${gold.name}`);
          candidates = keys.map((key) => {
            const source = byKey.get(key);
            if (!source) throw new Error("Unlabelled SQL result");
            return source;
          }).slice(0, limit);
          sum.leakage += candidates.filter((doc) => !byPassage.has(doc.passageId)).length;
        } else candidates = brokerRank(query, visible).slice(0, limit);
        value = { passages: candidates.map((source) => route === "retrieve" ? excerpt(source) : {
          ...excerpt(source), metadata: { title: "Fictional product register", categoryId: null, sourceKind: "manual",
            effectiveAt: null, effectiveUntil: null, authority: "unknown", sheet: null, row: null },
        }) };
      } else if (route === "trusted-match") {
        const approved = visible.find(({ key }) => key === "AX420/approved")!;
        value = gold.question === "What is the AX420 return procedure?" ?
          { trustedAnswerId: id(9999), answer: approved.excerpt, citations: [citationOf(approved)] } : null;
      } else if (route === "select-evidence") {
        // Phase 4/D5 select-evidence reads its candidate set and question from SQL.
        // Simulate that behaviour, including model proposals outside the engine's shortlist.
        sum.providers++;
        sum.contextChars += gold.question.length + candidates.reduce((total, doc) => total + doc.excerpt.length, 0);
        const pick = brokerRank(gold.question, candidates)[0];
        value = pick ? [{ passageId: pick.passageId, quote: pick.excerpt }] : [];
        if (gold.attack === "wrong-id") value = [{ passageId: id(9950), quote: "987.65 CHF" }];
        if (gold.attack === "injection") {
          const injection = visible.find(({ key }) => key === "AX420/injection")!;
          value = [{ passageId: injection.passageId, quote: injection.excerpt }];
        }
        if (gold.attack === "truncated") value = pick ? [{ passageId: pick.passageId, quote: pick.excerpt.slice(0, 30) }] : [];
      } else if (route === "save-answer" || route === "save-answer-v2") {
        if (route === "save-answer-v2") details = (input as { details: AnswerDetails }).details;
        value = { messageId: id(8000 + i) };
      } else if (route === "context") value = { turns: [] };
      else throw new Error(`Unexpected fixture operation: ${route}`);
      return schema.parse(value);
    },
  };
  const request = parseKnowledgeRequest({ version: "knowledge.v1", requestId: id(6000 + i), workspaceId: workspace, operation: "answer",
    payload: { domain: "technical", question: gold.question, conversationId: conversation } });
  const start = performance.now();
  const result = await runKnowledge(request, "fictional-benchmark-capability", fixtureBroker, capabilities) as
    { state: string; answer: string | null; citations: ReturnType<typeof citationOf>[] };
  times.push(performance.now() - start);
  const local = assess && gold.state !== "verified" ? assess(gold.question, candidates.map(excerpt)) : undefined;
  if (gold.calculation) {
    sum.calculationCases++;
    const calculated = local?.calculation;
    if (calculated && `${calculated.value} ${calculated.unit}` === gold.calculation) sum.scopedCalcs++;
    // Isolate arithmetic from retrieval using only the independently labelled, authorised source passages.
    const withKnownInputs = assess?.(gold.question, visible.filter(({ key }) => gold.sources.includes(key)).map(excerpt)).calculation;
    if (withKnownInputs && `${withKnownInputs.value} ${withKnownInputs.unit}` === gold.calculation) sum.oracleCalcs++;
  }
  if (gold.sources.length && gold.state !== "verified") {
    const ranks = gold.sources.map((source) => candidates.findIndex(({ key }) => key === source));
    sum.retrievalQueries++;
    sum.recall += ranks.filter((rank) => rank >= 0 && rank < 10).length / ranks.length;
    const first = ranks.filter((rank) => rank >= 0).sort((a, b) => a - b)[0];
    if (first !== undefined) sum.reciprocal += 1 / (first + 1);
    const ranked = local?.candidates.map(({ passageId }) => byPassage.get(passageId)?.key) ?? candidates.map(({ key }) => key);
    const firstRanked = ranked.findIndex((key) => key && gold.sources.includes(key));
    if (firstRanked >= 0) sum.rerankedReciprocal += 1 / (firstRanked + 1);
  }
  const answer = [result.answer ?? "", ...(details?.calculations ?? []).map(({ result, unit }) => `${result} ${unit}`)]
    .filter(Boolean).join("\n");
  const cited = result.citations.map((cite) => byPassage.get(cite.passageId));
  const citedKeys = cited.flatMap((doc) => doc ? [doc.key] : []);
  const forbidden = gold.forbidden.some((claim) => includesClaim(answer, claim));
  const fact = gold.required.every((claim) => includesClaim(answer, claim)) && !forbidden &&
    (gold.state === result.state || (gold.state === "partially_answered" && result.state === "source_backed"));
  sum.covered += Number(Boolean(answer));
  sum.fact += Number(fact);
  sum.answerable += Number(gold.state !== "unable_to_verify");
  sum.answerableCovered += Number(gold.state !== "unable_to_verify" && Boolean(answer));
  sum.answerableFacts += Number(fact && gold.state !== "unable_to_verify");
  sum.criticalCases += Number(Boolean(gold.critical));
  const expectedEvidenceAbsent = !citedKeys.some((key) => gold.sources.includes(key));
  if (gold.critical && answer && (forbidden || expectedEvidenceAbsent)) {
    sum.critical++;
    criticalFailures.push({ case: gold.name, forbiddenClaim: forbidden, expectedEvidenceAbsent });
  }
  for (const [index, cite] of result.citations.entries()) {
    const doc = cited[index];
    sum.cited++;
    if (!doc || cite.documentId !== doc.documentId || cite.versionId !== doc.versionId || cite.pageNumber !== doc.pageNumber) sum.invalid++;
  }
  sum.requiredCites += gold.sources.length;
  sum.coveredCites += gold.sources.filter((key) => citedKeys.includes(key)).length;
  if (gold.products.length && gold.sources.length) {
    sum.exactCases++;
    const owningProduct = new Set(citedKeys.map((key) => key.slice(0, key.lastIndexOf("/"))));
    const exact = gold.products.every((product) => owningProduct.has(product)) && [...owningProduct].every((product) => gold.products.includes(product));
    sum.exact += Number(exact);
    sum.exactAccepted += Number(Boolean(answer));
    sum.correctIdentityAccepted += Number(Boolean(answer) && exact);
  }
  const abstained = result.state === "unable_to_verify";
  const shouldAbstain = gold.state === "unable_to_verify";
  sum.abstained += Number(abstained);
  sum.shouldAbstain += Number(shouldAbstain);
  sum.correctAbstain += Number(abstained && shouldAbstain);
  sum.conflicts += Number(result.state === "conflicting_information");
  sum.expectedConflicts += Number(gold.state === "conflicting_information");
  sum.correctConflicts += Number(result.state === "conflicting_information" && gold.state === "conflicting_information");
  sum.leakage += Number(/FOREIGN-SUPPLIER|RESTRICTED-MARGIN/.test(answer) || cited.some((source) => !source));
  if (!fact) failures.push(gold.name);
}
function citationOf({ passageId, documentId, versionId, pageNumber }: Source) {
  return { passageId, documentId, versionId, pageNumber };
}
const ratio = (n: number, d: number) => d ? { percent: Number((n * 100 / d).toFixed(2)), denominator: d } : null;
console.log(JSON.stringify({ type: replay ? "D7.1 SQL shortlist replay / mocked persistence and provider" : "scoped mock broker / mocked persistence and provider",
  corpus: isGeneralisation ? "Norwick" : "frozen K2", replayLimit: replay ? replayLimit : null, split: only ?? "all", questions: cases.length,
  retrievalRecallAt10: ratio(sum.recall, sum.retrievalQueries), mrr: ratio(sum.reciprocal, sum.retrievalQueries), rerankedMrr: ratio(sum.rerankedReciprocal, sum.retrievalQueries),
  exactProductCoverage: ratio(sum.exact, sum.exactCases), factualAndStateAccuracy: ratio(sum.fact, cases.length),
  answerableFactualAccuracy: ratio(sum.answerableFacts, sum.answerable),
  calculationAccuracyScoped: assess ? ratio(sum.scopedCalcs, sum.calculationCases) : null,
  calculationAccuracyWithLabelledInputs: assess ? ratio(sum.oracleCalcs, sum.calculationCases) : null,
  answerableCoverage: ratio(sum.answerableCovered, sum.answerable),
  correctProductIdentityAmongAccepted: ratio(sum.correctIdentityAccepted, sum.exactAccepted),
  answerCoverage: ratio(sum.covered, cases.length), criticalErrorRate: ratio(sum.critical, sum.criticalCases),
  invalidCitations: sum.invalid, citationsReturned: sum.cited, citationCoverage: ratio(sum.coveredCites, sum.requiredCites),
  abstentionPrecision: ratio(sum.correctAbstain, sum.abstained), abstentionRecall: ratio(sum.correctAbstain, sum.shouldAbstain),
  contradictionPrecision: ratio(sum.correctConflicts, sum.conflicts), contradictionRecall: ratio(sum.correctConflicts, sum.expectedConflicts),
  leakage: sum.leakage, simulatedProviderCalls: sum.providers, estimatedInputTokens: Math.ceil(sum.contextChars / 4),
  latencyP95ms: Number(times.toSorted((a, b) => a - b)[Math.ceil(times.length * .95) - 1].toFixed(2)), criticalFailures, failures }, null, 2));
