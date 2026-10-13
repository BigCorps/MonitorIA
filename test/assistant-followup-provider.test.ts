import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { planDeterministicallyV2 } from "../src/assistant/deterministic-v2";
const require=createRequire(import.meta.url);

test("Standard/VIP provider interprets only ambiguous follow-ups; facts never leave the renderer", async () => {
  const { build }=require("esbuild");const output=resolve(`work/followup-provider-test-${process.pid}`);await mkdir(output,{recursive:true});
  const fixture=resolve("test/fixtures/assistant-followup-provider.ts");
  await build({entryPoints:["src/assistant/openai.ts"],bundle:true,platform:"node",format:"esm",packages:"external",outfile:output+"/provider.mjs",plugins:[{name:"synthetic-provider",setup(builder:any){
    builder.onResolve({filter:/^(openai|@\/src\/lib\/supabase\/admin|@\/src\/ai\/model-policy)$/},()=>({path:fixture}));
  }}]});
  const api=await import(pathToFileURL(output+"/provider.mjs").href);
  const id="11111111-1111-4111-8111-111111111111",camera="22222222-2222-4222-8222-222222222222";
  const directory={sites:[{id,name:"Local",timezone:"UTC"}],cameras:[{id:camera,name:"Entrada",siteId:id,sourceKind:"live_camera" as const}],zones:[],visualEntities:[],processes:[]};
  const base={currentDate:"2026-10-13",timezone:"UTC",selectedFrom:null,selectedTo:null,selectedCameraId:null,selectedSiteId:null,directory};
  const prior=planDeterministicallyV2({...base,message:"Resuma o que aconteceu hoje",history:[]}).plan;
  const history=[{role:"assistant" as const,content:"PRIVATE_EVENT_TEXT_MUST_NOT_LEAVE",plan:prior}];
  const old=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY="synthetic-provider-no-network";
  let authorized=0;const authorizeProvider=async()=>{authorized++};
  try{for(const organizationId of["standard","vip"]){
    const state: { requests: Array<Record<string, any>>; response: Record<string, unknown>; fail: boolean } = (globalThis as any).__followupProvider={requests:[],response:{intent:"detail",cameraIndex:null,sections:["summary","evidence","limitations"]},fail:false};
    const simple=await api.planAssistantQuery({...base,organizationId,history,message:"detalhe mais",authorizeProvider});
    assert.equal(simple.source,"deterministic_v2");assert.equal(state.requests.length,0);
    const interpreted=await api.planAssistantQuery({...base,organizationId,history,message:"Pode elaborar sua resposta? teste@example.invalid rtsp://10.0.0.1/private",authorizeProvider});
    assert.equal(interpreted.source,"openai_followup_v3");assert.equal(state.requests.length,1);assert.ok(interpreted.plan.plannerNotes.includes("conversation:detail"));
    assert.equal(state.requests[0].store,false);assert.ok(state.requests[0].max_output_tokens<=500);
    assert.doesNotMatch(JSON.stringify(state.requests),/PRIVATE_EVENT_TEXT|teste@example|rtsp:|10\.0\.0\.1/);
    assert.equal(interpreted.model,organizationId==="vip"?"gpt-6-luna":"gpt-5-nano");
    const answer=await api.answerAssistantQuery({organizationId,message:"detalhe",plan:interpreted.plan,retrievedData:{},allowedEvidenceIds:[camera],history,evidence:[{id:camera,cameraName:"Entrada",headline:"Fato sintético",summary:"Evidência autorizada",startedAt:"13/10/2026 11:44"},{id:id,cameraName:"FORBIDDEN",headline:"FORBIDDEN",summary:"FORBIDDEN",startedAt:""}]});
    assert.match(answer.answer.answer,/Fato sintético/);assert.doesNotMatch(answer.answer.answer,/FORBIDDEN/);assert.equal(state.requests.length,1);
    const beforeQualified = state.requests.length;
    for (const message of ["Pode elaborar sua resposta com crianças?", "Pode elaborar sua resposta nos últimos 5 minutos?", "Pode elaborar sua resposta na câmera Entrada?"]) {
      await assert.rejects(()=>api.planAssistantQuery({...base,organizationId,history,message,authorizeProvider}),/assistant_clarification_required/);
    }
    assert.equal(state.requests.length,beforeQualified);
    state.response={intent:"detail",cameraIndex:null,sections:["summary"],fromDate:"2000-01-01"};
    await assert.rejects(()=>api.planAssistantQuery({...base,organizationId,history,message:"Pode elaborar sua resposta?",authorizeProvider}),/assistant_clarification_required/);
    state.fail=true;await assert.rejects(()=>api.planAssistantQuery({...base,organizationId,history,message:"Pode elaborar sua resposta?",authorizeProvider}),/assistant_clarification_required/);
    state.fail=false;const calls=state.requests.length;
    await assert.rejects(()=>api.planAssistantQuery({...base,organizationId,history,message:"Pode elaborar sua resposta?",authorizeProvider:async()=>{throw Error("assistant_allowance_exhausted")}}),/assistant_allowance_exhausted/);
    assert.equal(state.requests.length,calls);
  }assert.equal(authorized,6);}finally{if(old===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=old;delete (globalThis as any).__followupProvider;}
});
