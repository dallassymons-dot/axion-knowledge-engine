import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const keys=JSON.parse(readFileSync(process.env.AXION_FIXTURE_CONFIG,"utf8"));
const transfer=process.env.AXION_D72==="true" ? "https://127.0.0.1:3210" : undefined;
const engine=process.argv[2]==="engine";
const exe=engine?["src/main.ts"]:["node_modules/next/dist/bin/next","dev","--hostname","127.0.0.1","--port","3200","--webpack"];
const env=engine?{
 ...(transfer ? {HUB_BROKER_D72_ENABLED:"true",HUB_DOCUMENT_TRANSFER_ORIGIN:transfer} : {}),
 HUB_ISSUER:"axion-local-hub",HUB_KEYS_JSON:JSON.stringify({local:keys.pub}),
 HUB_BROKER_ORIGIN:"http://127.0.0.1:3200",HUB_BROKER_ADMISSION_TOKEN:keys.admission,
 AXION_KNOWLEDGE_LOCAL_TEST:"true",PORT:process.env.AXION_FIXTURE_ENGINE_PORT??"3201",HUB_BROKER_D71_ENABLED:process.env.AXION_D71??"false",
}:{
 ...(transfer ? {AXION_KNOWLEDGE_BROKER_D72_ENABLED:"true",AXION_KNOWLEDGE_TRANSFER_ORIGIN:transfer,AXION_KNOWLEDGE_TRANSFER_SECRET:keys.transferSecret} : {}),
 NEXT_PUBLIC_SUPABASE_URL:"http://127.0.0.1:49914",NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:keys.anon,
 NEXT_PUBLIC_SITE_URL:"http://127.0.0.1:3200",NEXT_PUBLIC_DEMO_MODE:"false",AXION_SHARED_PLATFORM_ENABLED:"true",
 AXION_KNOWLEDGE_ENGINE_ORIGIN:"http://127.0.0.1:3201",AXION_KNOWLEDGE_ISSUER:"axion-local-hub",
 AXION_KNOWLEDGE_KEY_ID:"local",AXION_KNOWLEDGE_SIGNING_KEY:keys.priv,AXION_KNOWLEDGE_ADMISSION_TOKEN:keys.admission,
 AXION_KNOWLEDGE_SUPABASE_SERVER_KEY:keys.secret,AXION_KNOWLEDGE_ALLOW_PROVIDER_CALLS:"true",
 AXION_KNOWLEDGE_BROKER_D71_ENABLED:process.env.AXION_D71??"false",
 NODE_OPTIONS:"--import=" + fileURLToPath(new URL("./mock-provider.mjs", import.meta.url)),
};
const child=spawn("node",exe,{env:{...process.env,...env},cwd:engine?process.env.AXION_FIXTURE_ENGINE:process.env.AXION_FIXTURE_DASHBOARD,stdio:"inherit"});
child.on("exit",(code)=>process.exitCode=code??1);

for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill(signal));
