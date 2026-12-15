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
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
}).parse(process.env);
const keys = z.record(z.string(), z.string()).parse(JSON.parse(config.HUB_KEYS_JSON));
const server = knowledgeServer(verifyAssertions(config.HUB_ISSUER, keys),
  httpBroker(config.HUB_BROKER_ORIGIN, config.HUB_BROKER_ADMISSION_TOKEN, fetch,
    process.env.NODE_ENV !== "production" && process.env.AXION_KNOWLEDGE_LOCAL_TEST === "true",
    config.HUB_DOCUMENT_TRANSFER_ORIGIN, config.HUB_BROKER_D71_ENABLED === "true", config.HUB_BROKER_D72_ENABLED === "true"),
  { answerLimit: config.HUB_BROKER_D71_ANSWER_LIMIT });
server.listen(config.PORT, config.HUB_LISTEN_HOST, () => console.log(`Axion Knowledge engine listening on ${config.PORT}`));
