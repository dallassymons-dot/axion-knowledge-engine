// USD public list prices checked on 15 December 2026. See the cost report for account exclusions.
const assumptions = {
  employeesPerWorkspace: 20, workdays: 20, questionsPerEmployeePerDay: 5,
  catalogDocuments: 100, ingestionsPerWorkspaceMonthly: 100, mbPerDocument: 4, retainedVersions: 3,
  documentReadsPerIngest: 2, otherDownloadGbPerWorkspaceMonthly: 0.02, ocrDocumentFraction: 0.1, ocrPagesPerScan: 2,
  passagesPerIngestion: 60, passageTokens: 120, retrievalTokens: 120, retrievalFraction: 1,
  modelFallbackFraction: 0.2, fallbackInputTokens: 3000, fallbackOutputTokens: 180,
};
const rates = {
  engineNode: 24, dashboardSeat: 20, database: 25, includedStorageGb: 100, includedUncachedEgressGb: 250,
  storageGb: 0.0213, egressGb: 0.09, embeddingPerMillion: 0.02, generationInputPerMillion: 0.75, generationOutputPerMillion: 4.50,
};
const two = (cost) => Math.round(cost * 100) / 100;
const cases = [[10, 1], [50, 2], [100, 4]].map(([workspaces, nodes]) => {
  const a = assumptions;
  const people = workspaces * a.employeesPerWorkspace;
  const questions = people * a.questionsPerEmployeePerDay * a.workdays;
  const ingestions = workspaces * a.ingestionsPerWorkspaceMonthly;
  const ocrPages = ingestions * a.ocrDocumentFraction * a.ocrPagesPerScan;
  const storageGb = workspaces * a.catalogDocuments * a.retainedVersions * a.mbPerDocument / 1000;
  const uncachedEgressGb = ingestions * a.mbPerDocument * a.documentReadsPerIngest / 1000 + workspaces * a.otherDownloadGbPerWorkspaceMonthly;
  const embeddingTokens = ingestions * a.passagesPerIngestion * a.passageTokens + questions * a.retrievalFraction * a.retrievalTokens;
  const providerSelections = questions * a.modelFallbackFraction;
  const providerInputTokens = providerSelections * a.fallbackInputTokens;
  const providerOutputTokens = providerSelections * a.fallbackOutputTokens;
  const fixedAxion = nodes * rates.engineNode + rates.dashboardSeat + rates.database;
  const usageAxion = Math.max(0, storageGb - rates.includedStorageGb) * rates.storageGb +
    Math.max(0, uncachedEgressGb - rates.includedUncachedEgressGb) * rates.egressGb;
  const customerEmbedding = embeddingTokens * rates.embeddingPerMillion / 1e6;
  const customerGeneration = (providerInputTokens * rates.generationInputPerMillion + providerOutputTokens * rates.generationOutputPerMillion) / 1e6;
  return { workspaces, nodes, people, questions, ingestions, ocrPages, storageGb, uncachedEgressGb, embeddingTokens,
    providerSelections, providerInputTokens, providerOutputTokens, fixedAxion, usageAxion: two(usageAxion),
    AxionSubtotalUSD: two(fixedAxion + usageAxion), customerEmbeddingUSD: two(customerEmbedding),
    customerGenerationUSD: two(customerGeneration), customerTotalUSD: two(customerEmbedding + customerGeneration),
    optionalProviderCalls: { vision: 0, transcription: 0, externalResearch: 0, backgroundAnalysis: 0 } };
});
console.log(JSON.stringify({ currency: "USD", priceCheckedOn: "2026-12-15", assumptions, rates, cases }, null, 2));
