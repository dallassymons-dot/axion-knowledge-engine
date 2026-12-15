import { extractionWorkerLimit } from "./extraction.ts";
import { z } from "zod";
import { httpBroker } from "./broker.ts";
import { verifyAssertions } from "./security.ts";
import { knowledgeServer } from "./server.ts";

const config = z.object({
  HUB_ISSUER: z.string().min(1), HUB_KEYS_JSON: z.string().min(1),
  HUB_BROKER_ORIGIN: z.url(), HUB_BROKER_ADMISSION_TOKEN: z.string().min(1),
  HUB_BROKER_D71_ENABLED: z.enum(["true", "false"]).default("false"),
  HUB_BROKER_D71_ANSWER_LIMIT: z.coerce.number().int().min(1).max(20).optional(),
  HUB_BROKER_D72_ENABLED: z.enum(["true", "false"]).default("false"),
  HUB_DOCUMENT_TRANSFER_ORIGIN: z.url().optional(),
  HUB_LISTEN_HOST: z.enum(["127.0.0.1", "0.0.0.0", "::1", "::"]).default("127.0.0.1"),
  AXION_MAX_ACTIVE: z.coerce.number().int().min(1).max(64).default(8),
  AXION_MAX_INGRESS: z.coerce.number().int().min(1).max(128).optional(),
  AXION_MAX_INGESTION: z.coerce.number().int().min(1).max(4).optional(),
  AXION_MAX_WORKSPACE: z.coerce.number().int().min(1).max(64).optional(),
  AXION_SHUTDOWN_MS: z.coerce.number().int().min(100).max(190000).default(25000),
  AXION_METRICS_LOG: z.enum(["true", "false"]).default("false"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
}).parse(process.env);
const keys = z.record(z.string(), z.string()).parse(JSON.parse(config.HUB_KEYS_JSON));
const ingestionLimit = config.AXION_MAX_INGESTION ?? Math.min(2, config.AXION_MAX_ACTIVE, extractionWorkerLimit);
if (ingestionLimit > extractionWorkerLimit) throw new Error("Ingestion concurrency exceeds extraction capacity");
const server = knowledgeServer(verifyAssertions(config.HUB_ISSUER, keys),
  httpBroker(config.HUB_BROKER_ORIGIN, config.HUB_BROKER_ADMISSION_TOKEN, fetch,
    process.env.NODE_ENV !== "production" && process.env.AXION_KNOWLEDGE_LOCAL_TEST === "true",
    config.HUB_DOCUMENT_TRANSFER_ORIGIN, config.HUB_BROKER_D71_ENABLED === "true", config.HUB_BROKER_D72_ENABLED === "true"),
  { answerLimit: config.HUB_BROKER_D71_ANSWER_LIMIT, maxActive: config.AXION_MAX_ACTIVE, maxIngress: config.AXION_MAX_INGRESS,
    maxIngestion: ingestionLimit, maxWorkspace: config.AXION_MAX_WORKSPACE,
    metrics: config.AXION_METRICS_LOG === "true" ? (entry) => console.error(JSON.stringify(entry)) : undefined });
server.listen(config.PORT, config.HUB_LISTEN_HOST, () => console.log(`Axion Knowledge engine listening on ${config.PORT}`));


function shutdown() {
  const hardExit = setTimeout(() => process.exit(1), config.AXION_SHUTDOWN_MS + 2000);
  hardExit.unref();
  void server.drain(config.AXION_SHUTDOWN_MS).then(() => { clearTimeout(hardExit); });
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
