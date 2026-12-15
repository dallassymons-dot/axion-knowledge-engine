const original=globalThis.fetch;
globalThis.fetch=async(input,options)=>{
 const url=new URL(typeof input==="string"?input:input instanceof URL?input:input.url);
 if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return original(input,options);
 if (url.hostname !== "api.openai.com") throw new Error("Unexpected external call from integration fixture");
 const body=JSON.parse(options.body);
 if(url.pathname.endsWith("/embeddings")) return Response.json({
  data:body.input.map((_,index)=>({index,embedding:Array(1536).fill(process.env.AXION_D72==="true" ? 0.000123456 : 0.0125)})),
  usage:{prompt_tokens:8},
 });
 const question=JSON.parse(body.messages[1].content);
 const record=question.passages.find((p)=>p.excerpt.includes("AX-0042")&&p.excerpt.includes("87.50"));
 return Response.json({choices:[{message:{content:JSON.stringify({quotes:record?
  [{passageId:record.passageId,quote:"Product Code: AX-0042 | Price: 87.50"}]:[]})}}],usage:{prompt_tokens:8,completion_tokens:7}});
};
