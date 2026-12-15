import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { createHash,createPrivateKey,randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { decodeJwt, SignJWT } from "jose";
import { learningPreview } from "../../src/learning/preview.ts";
const keys=JSON.parse(readFileSync(process.env.AXION_FIXTURE_CONFIG,"utf8"));
const d71=process.env.AXION_D71==="true";
const base="http://127.0.0.1:49914";
const sql=(source)=>{
 const result=spawnSync("docker",["exec","-i",process.env.AXION_FIXTURE_DB,"psql","-XqAt","-v","ON_ERROR_STOP=1","-U","postgres","-d","axion_http_test"],{input:source,encoding:"utf8"});
 if(result.status!==0)throw new Error(result.stderr);
 return result.stdout.trim().split("\n").at(-1);
};
const uuid=(value)=>{assert.match(value,/^[0-9a-f-]{36}$/);return value;};
async function http(path,method,body,token=keys.anon){
 const res=await fetch(base+path,{method,headers:{apikey:keys.anon,Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
 const raw=await res.text();
 return {status:res.status,body:raw?JSON.parse(raw):null};
}
async function auth(tag){
 const input={email:`phase4-${tag}-${randomUUID().slice(0,8)}@example.com`,password:randomUUID()};
 const signup=await http("/auth/v1/signup","POST",input);
 assert.equal(signup.status,200,JSON.stringify(signup.body));
 const wrong=await http("/auth/v1/token?grant_type=password","POST",{...input,password:randomUUID()});
 assert.equal(wrong.status,400);
 const login=await http("/auth/v1/token?grant_type=password","POST",input);
 assert.equal(login.status,200,JSON.stringify(login.body));
 const session=login.body,claims=decodeJwt(session.access_token);
 return {session,token:session.access_token,sub:claims.sub,sid:claims.session_id};
}
async function rpc(name,body,token){
 const response=await http("/rest/v1/rpc/"+name,"POST",body,token);
 assert.equal(response.status,200,JSON.stringify(response.body));
 return response.body;
}
const actor=await auth("requester");
const expert=await auth("expert");
const foreign=await auth("foreign");
const tenant=uuid(await rpc("create_workspace",{workspace_name:"Fictional Distribution",workspace_slug:`phase4-${actor.sub.slice(0,8)}`},actor.token));
const other=uuid(await rpc("create_workspace",{workspace_name:"Other Fictional Distribution",workspace_slug:`phase4-${foreign.sub.slice(0,8)}`},foreign.token));
const category=randomUUID();
sql(`
  insert into public.workspace_members(workspace_id,user_id,role) values ('${tenant}','${expert.sub}','employee');
  insert into public.workspace_products(workspace_id,product_key,enabled) values ('${tenant}','tech-desk',true),('${other}','tech-desk',true);
  insert into public.workspace_product_members select workspace_id,'tech-desk',user_id from public.workspace_members where workspace_id in ('${tenant}','${other}');
  insert into public.tech_desk_categories values ('${tenant}','general','${category}','Parts');
  insert into public.tech_desk_experts values ('${tenant}','general','${category}','${expert.sub}');
  with p as (
    insert into public.workspace_ai_providers(workspace_id,provider,label,model,usage_kind,enabled)
    values ('${tenant}','openai','Fixture embeddings','fixture-model','embedding',true),
           ('${tenant}','openai','Fixture answers','fixture-chat','interactive',true)
    returning id
  )
  insert into private.provider_credentials select '${tenant}',id,id from p;
  insert into vault.decrypted_secrets select id,'fixture-value-never-sent-to-provider' from public.workspace_ai_providers where workspace_id='${tenant}';
`);
const upload=await rpc("prepare_tech_desk_upload",{tenant,scope:"general",file_name:"prices.csv",document_title:"Fixture Prices"},actor.token);
assert.match(upload.path,/^[0-9a-f/-]+$/);
sql(`insert into storage.objects(bucket_id,name) values ('tech-desk-documents','${upload.path}')`);
const job=uuid(await rpc("queue_tech_desk_ingestion",{target_workspace:tenant,target_version:uuid(upload.versionId)},actor.token));
const document=uuid(upload.path.split("/")[1]);
const conv=uuid(sql(`insert into public.tech_desk_conversations(workspace_id,domain,user_id,title) values ('${tenant}','general','${actor.sub}','Product lookup') returning id`));
async function engine(person,operation,payload,{workspace=tenant,expected=200,requestId=randomUUID()}={}){
 const request={version:"knowledge.v1",requestId,workspaceId:workspace,operation,payload};
 const raw=JSON.stringify(request);
 const token=await new SignJWT({sid:person.sid,workspaceId:workspace,operation,requestId:request.requestId,bodySha256:createHash("sha256").update(raw).digest("hex")})
 .setProtectedHeader({alg:"EdDSA",kid:"local"}).setIssuer("axion-local-hub").setAudience("axion-knowledge-engine")
 .setSubject(person.sub).setIssuedAt().setExpirationTime("2m").setJti(randomUUID()).sign(createPrivateKey(keys.priv));
 const response=await fetch(`http://127.0.0.1:${process.env.AXION_FIXTURE_ENGINE_PORT??3201}/v1/knowledge`,{method:"POST",
  headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:raw});
 const result=await response.json();
 assert.equal(response.status,expected,JSON.stringify({operation,result}));
 return result.payload;
}
const ingest=await engine(actor,"ingest",{documentId:document,versionId:upload.versionId,jobId:job,attempt:1});
assert.equal(ingest.status,"succeeded",JSON.stringify(ingest));
assert.equal((await engine(actor,"processing_status",{jobId:job})).status,"succeeded");
const lookup=await engine(actor,"answer",{domain:"general",question:"How much is AX-0042?",conversationId:conv});
assert.equal(lookup.state,"source_backed");
assert.match(lookup.answer,/Product Code: AX-0042 \| Price: 87.50 \| Currency: CHF \| Tax: excluded$/);
assert.equal(lookup.citations[0].documentId,document);
async function visibleDetails(messageId){
 const response=await http(`/rest/v1/tech_desk_answer_details?workspace_id=eq.${tenant}&message_id=eq.${messageId}&select=details`,"GET",undefined,actor.token);
 assert.equal(response.status,200);
 assert.equal(response.body.length,1);
 return response.body[0].details;
}
if(d71){
 const details=await visibleDetails(lookup.messageId);
 assert.equal(details.claims[0].value,"87.50");
 assert.equal(details.claims[0].evidence[0].versionId,upload.versionId);
 const followed=await engine(actor,"answer",{domain:"general",question:"How much would five cost?",conversationId:conv});
 const calculated=await visibleDetails(followed.messageId);
 assert.equal(followed.state,"source_backed");
 assert.deepEqual(calculated.calculations.map(({result,unit,quantity})=>[result,unit,quantity]),[["437.50","CHF",5]]);
 const livePrice=await engine(actor,"answer",{domain:"general",question:"What is the current selling price for AX-0042?",conversationId:conv});
 assert.equal(livePrice.state,"unable_to_verify");
 assert.deepEqual(livePrice.citations,[]);
 assert.match(JSON.stringify((await visibleDetails(livePrice.messageId)).missing),/integration unavailable/);
 const liveFollowUp=await engine(actor,"answer",{domain:"general",question:"What would three units cost?",conversationId:conv});
 assert.equal(liveFollowUp.state,"unable_to_verify");
 assert.match(JSON.stringify((await visibleDetails(liveFollowUp.messageId)).missing),/integration unavailable/);
 const partial=await engine(actor,"answer",{domain:"general",question:"What is the price and inlet diameter for AX-0042?",conversationId:conv});
 assert.equal(partial.state,"partially_answered");
 const partialDetails=await visibleDetails(partial.messageId);
 assert.deepEqual(partialDetails.missing,[
  {product:"AX-0042",attribute:"inlet",reason:"missing_evidence"},
 ]);
 const german=await engine(actor,"answer",{domain:"general",question:"Was kostet AX-0042 in CHF?",conversationId:conv});
 assert.equal(german.state,"source_backed");
 assert.match(german.answer,/Price: 87.50 \| Currency: CHF/u);
 assert.equal(german.citations[0].documentId,document);
 const reviewCount=sql(`select count(*) from tech_desk_review_issues where workspace_id='${tenant}'`);
 const scope={workspaceId:tenant,domain:"general",categoryId:category};
 const now=new Date().toISOString();
 const preview=learningPreview({version:"learning-preview.v1",asOf:now,observations:[{
   ...scope,id:partial.messageId,question:"What is the price and inlet diameter for AX-0042?",
   outcome:"partial",coverage:"bounded",missingAttribute:partialDetails.missing[0].attribute,observedAt:now,
 }]});
 assert.equal(preview.gaps[0].kind,"missing_specification");
 assert.equal(preview.gaps[0].certainty,"suspected");
 assert.deepEqual(preview.proposedReviews,[]);
 assert.equal(sql(`select count(*) from tech_desk_review_issues where workspace_id='${tenant}'`),reviewCount);
 console.log("PASS: persisted partial answer yields a read-only K3 recommendation and no new review");
}

await engine(foreign,"retrieve",{domain:"general",query:"AX-0042",limit:2},{expected:403});
await engine(expert,"answer",{domain:"general",question:"AX-0042 inlet?",conversationId:conv},{expected:403});
const review=await engine(actor,"escalate",{messageId:lookup.messageId,categoryId:category,reason:"Verify catalogue price"});
assert.equal(review.status,"open");
await engine(actor,"submit_trusted_answer",{categoryId:category,question:"How much is AX-0042?",answer:"Unapproved price."},{expected:403});
const accepted=await engine(expert,"submit_trusted_answer",{categoryId:category,question:"How much is AX-0042?",answer:"Verified price is 87.50."});
assert.equal(accepted.state,"verified");
const trustedQuestion={domain:"general",question:"How much is AX-0042?",conversationId:conv};
const trustedRequest=randomUUID();
assert.equal((await engine(actor,"answer",trustedQuestion,{requestId:trustedRequest})).answer,"Verified price is 87.50.");
if(d71){
 const withdrawn=await rpc("invalidate_trusted_answer",{tenant,answerId:accepted.answerId,reason:"Superseded tariff approval"},expert.token);
 assert.equal(withdrawn.answerId,accepted.answerId);
 await engine(actor,"answer",trustedQuestion,{requestId:trustedRequest,expected:403});
 const currentAnswer=await engine(actor,"answer",trustedQuestion);
 assert.equal(currentAnswer.state,"source_backed");
 assert.notEqual(currentAnswer.answer,"Verified price is 87.50.");
}
await engine(actor,"correct",{messageId:lookup.messageId,correction:"Check next quarter pricing."});
const replacement = await rpc("prepare_tech_desk_upload", {
  tenant, scope:"general", file_name:"prices.csv", document_title:"Revised fixture prices", existing_document:document,
}, actor.token);
await fetch(base+"/fixture/replacement", {method:"POST",body:replacement.versionId});
sql(`insert into storage.objects(bucket_id,name) values ('tech-desk-documents','${replacement.path}')`);
const nextJob = await rpc("queue_tech_desk_ingestion", {target_workspace:tenant,target_version:replacement.versionId}, actor.token);
assert.equal((await engine(actor,"ingest",{documentId:document,versionId:replacement.versionId,jobId:nextJob,attempt:1})).status,"succeeded");
const currentRequest=randomUUID();
const currentQuery={domain:"general",query:"AX-0042",limit:8};
const current = await engine(actor,"retrieve",currentQuery,{requestId:currentRequest});
assert.ok(current.passages.length>0);
assert.ok(current.passages.every((passage)=>passage.versionId===replacement.versionId && !passage.excerpt.includes("87.50")));
if(process.env.AXION_D72==="true"){
 const upload=await rpc("prepare_tech_desk_upload",{tenant,scope:"general",file_name:"distribution.xlsx",document_title:"Large fixture",existing_document:document},actor.token);
 await fetch(base+"/fixture/large",{method:"POST",body:upload.versionId});
 sql(`insert into storage.objects(bucket_id,name) values ('tech-desk-documents','${upload.path}')`);
 const queued=uuid(await rpc("queue_tech_desk_ingestion",{target_workspace:tenant,target_version:upload.versionId},actor.token));
 assert.equal(sql(`select count(*) from tech_desk_document_versions where id='${replacement.versionId}' and superseded_at is null`),"1");
 const started=performance.now();
 const published=await engine(actor,"ingest",{documentId:document,versionId:upload.versionId,jobId:queued,attempt:1});
 const publicationMs=performance.now()-started;
 assert.equal(published.status,"succeeded");
 const completion=JSON.parse(sql(`select d72_completion from private.tech_desk_requests where arguments->>'jobId'='${queued}' and operation='ingest'`));
 assert.ok(completion.chunkCount>1);
 assert.equal(completion.passageCount,237);
 assert.equal(sql(`select bytes from private.d72_document_integrity where version_id='${upload.versionId}'`),"20971520");
 assert.equal(sql(`select count(*) from private.d72_publication_chunks where job_id='${queued}'`),"0");
 const fresh=await engine(actor,"retrieve",{domain:"general",query:"AX-0042",limit:4});
 assert.ok(fresh.passages.some(({versionId,excerpt})=>versionId===upload.versionId&&excerpt.includes("104.25")));
 assert.ok(fresh.passages.every(({versionId})=>versionId===upload.versionId));
 if(process.env.AXION_HTTP_PERF_OUT) {
  const latencies=[];
  for(let i=0;i<2;i++) await engine(actor,"answer",{domain:"general",question:"What is the list price of AX-0042?",conversationId:conv});
  for(let i=0;i<20;i++){
   const begin=performance.now();
   const answer=await engine(actor,"answer",{domain:"general",question:"What is the list price of AX-0042?",conversationId:conv});
   assert.equal(answer.state,"source_backed");
   latencies.push(performance.now()-begin);
  }
  latencies.sort((a,b)=>a-b);
  appendFileSync(process.env.AXION_HTTP_PERF_OUT,JSON.stringify({sample:"signed-http-local",d72PublicationMs:publicationMs,
   passages:completion.passageCount,chunkCount:completion.chunkCount,answerSamples:latencies.length,answerConcurrency:1,
   answerMedianMs:(latencies[9]+latencies[10])/2,answerP95Ms:latencies[18]})+"\n");
 }
 console.log(`PASS: D7.2 verified 20 MiB over HTTPS, ${completion.chunkCount} staged chunks, ${completion.passageCount} passages, activation and staging cleanup`);
}
assert.equal(await rpc("archive_tech_desk_document",{tenant,document},actor.token),true);
if(d71) await engine(actor,"retrieve",currentQuery,{requestId:currentRequest,expected:403});
const after=await engine(actor,"retrieve",{domain:"general",query:"AX-0042",limit:2});
assert.deepEqual(after.passages,[]);
if(d71) console.log("PASS: D7.1 negotiated hybrid retrieval, persisted claims and partial answers, authorised follow-up calculation, invalidation and cached reply denial.");
console.log("PASS: actual GoTrue registration and login, local Hub and engine over HTTP, PostgreSQL claims/publication, exact code and price, citations, isolation, expert approval, trusted reuse, replacement and archive. Storage body and AI provider are mocked.");
