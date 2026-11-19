import test from "node:test";
import assert from "node:assert/strict";
import type OpenAI from "openai";
import {analyzePdvTemporalSequence,PDV_OPENAI_VISION_MODEL,PDV_COUNTER_PROMPT_VERSION,PDV_COUNTER_PROMPT,selectPdvVisionFrameIndices,estimatePdvOpenAiCostUsd} from "../src/vision/pdv-temporal-provider";
const id="00000000-0000-4000-8000-000000000001",second="00000000-0000-4000-8000-000000000002";
const sequence={version:1,organizationId:id,cameraId:id,sessionId:id,zoneId:id,branchId:"37766",terminalId:"8CFE728B0857",startedAt:"2026-10-28T12:00:00Z",endedAt:"2026-10-28T12:00:00.500Z",clock:{status:"unverified",offsetSeconds:0,uncertaintyMs:null},coverage:{sessionComplete:false,maximumGapMs:500},frames:[{evidenceId:id,sequence:0,offsetMs:0},{evidenceId:second,sequence:1,offsetMs:500}]};
const image="data:image/jpeg;base64,"+Buffer.from([255,216,255,224,0,2,255,217]).toString("base64");
const images=[{evidenceId:id,dataUrl:image},{evidenceId:second,dataUrl:image}];
const output={version:1,sessionActivity:"uncertain",tracks:[],uncertainties:["insufficient_sequence"]};
const response=(result:unknown=output)=>({id:"response-1",usage:{prompt_tokens:200,completion_tokens:30,prompt_tokens_details:{cached_tokens:100},estimated_cost:0.0001},choices:[{finish_reason:"stop",message:{content:JSON.stringify(result)}}]});
function client(create:(body:any,options:any)=>Promise<any>){return {chat:{completions:{create}}} as unknown as OpenAI;}
test("grouped sequence makes one request and preserves actual provider usage",async()=>{
 let calls=0;let body:any;
 const result=await analyzePdvTemporalSequence(sequence,images,{client:client(async request=>{calls++;body=request;return response();})});
 assert.equal(calls,1);assert.equal(result.status,"completed");assert.equal(result.usage.inputTokens,200);assert.equal(result.usage.estimatedCostUsd,estimatePdvOpenAiCostUsd(200,100,30));assert.equal(result.usage.provider,"openai");
 assert.equal(PDV_OPENAI_VISION_MODEL,"gpt-6-luna");
 assert.equal(body.stream,false);assert.equal(body.model,PDV_OPENAI_VISION_MODEL);assert.equal(body.max_completion_tokens,2048);assert.equal(body.reasoning_effort,"none");assert.equal(body.max_tokens,undefined);assert.equal(body.temperature,undefined);
 assert.equal(body.messages[1].content.filter((p:any)=>p.type==="image_url").length,2);
 assert.equal(body.messages[1].content.filter((p:any)=>p.type==="image_url").every((p:any)=>p.image_url.detail==="low"),true);
 assert.doesNotMatch(body.messages[1].content[0].text,/registeredUnits|sales|receipt|saleId/);
 assert.equal(PDV_COUNTER_PROMPT_VERSION,"counter-items-v2");
 assert.equal(body.messages[0].content,PDV_COUNTER_PROMPT);
 assert.match(PDV_COUNTER_PROMPT,/PRODUTO FÍSICO DISTINTO/);
 assert.match(PDV_COUNTER_PROMPT,/SOBRE O BALCÃO/);
 assert.match(PDV_COUNTER_PROMPT,/on_counter/);
 assert.match(PDV_COUNTER_PROMPT,/NÃO recebe cupom/);
 assert.match(PDV_COUNTER_PROMPT,/NÃO deve inferir SKU/);
 assert.match(PDV_COUNTER_PROMPT,/NÃO o número máximo simultâneo/);
 assert.match(PDV_COUNTER_PROMPT,/celulares pessoais.*PIX.*maquininhas de cartão.*other_object/);
 assert.match(PDV_COUNTER_PROMPT,/Na dúvida, use unknown/);
});
test("malformed model output is inconclusive while paid usage remains known",async()=>{
 const invalid={...output,tracks:[{trackId:"a",confidence:.99,probableClass:"packaged_item",movements:[{movement:"bagged",confidence:.99,evidenceIds:[id,"00000000-0000-4000-8000-000000000099"]}]}]};
 const result=await analyzePdvTemporalSequence(sequence,images,{client:client(async()=>response(invalid))});
 assert.equal(result.status,"inconclusive");assert.equal(result.reason,"invalid_citations");assert.equal(result.usage.status,"known");assert.equal(result.usage.providerCalls,1);
});
test("external URL and foreign evidence never reach provider",async()=>{
 let calls=0;const c=client(async()=>{calls++;return response();});
 await assert.rejects(()=>analyzePdvTemporalSequence(sequence,[{...images[0]!,dataUrl:"https://private.example/file.jpg"},images[1]!],{client:c}),/images_invalid/);
 await assert.rejects(()=>analyzePdvTemporalSequence(sequence,[{...images[0]!,evidenceId:"unknown"},images[1]!],{client:c}),/images_invalid/);
 assert.equal(calls,0);
});
test("deadline aborts once and absent usage is unknown rather than zero",async()=>{
 let calls=0;
 const result=await analyzePdvTemporalSequence(sequence,images,{timeoutMs:10,client:client(async(_,options)=>{calls++;return new Promise((_,reject)=>options.signal.addEventListener("abort",()=>reject(new Error("private error")),{once:true}));})});
 assert.equal(result.reason,"timeout");assert.equal(calls,1);assert.equal(result.usage.status,"unknown");assert.equal(result.usage.inputTokens,null);assert.equal(result.usage.estimatedCostUsd,null);
});

test("64 server-authorized frames are sampled to 16 with immutable evidence identifiers and no complete-coverage claim",async()=>{
 const idFor=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
 const frames=Array.from({length:64},(_,i)=>({evidenceId:idFor(i+1),sequence:i,offsetMs:i*100}));
 const clip={...sequence,endedAt:"2026-10-28T12:00:06.400Z",coverage:{sessionComplete:false,maximumGapMs:100},frames};
 const inputs=frames.map(f=>({evidenceId:f.evidenceId,dataUrl:image}));
 const indices=selectPdvVisionFrameIndices(64);
 assert.equal(indices.length,16);assert.equal(indices[0],0);assert.equal(indices[15],63);
 let request:any;
 const result=await analyzePdvTemporalSequence(clip,inputs,{client:client(async body=>{request=body;return response();})});
 assert.equal(result.status,"completed");
 const content=request.messages[1].content as Array<{type:string;text?:string;image_url?:{url:string;detail:string}}>;
 assert.equal(content.filter(c=>c.type==="image_url").length,16);
 assert.equal(content.filter(c=>c.type==="image_url").every(c=>c.image_url?.detail==="low"),true);
 assert.deepEqual(content.filter(c=>c.type==="text").slice(1).map(c=>JSON.parse(c.text!).evidenceId),indices.map(i=>frames[i]!.evidenceId));
 assert.equal(JSON.parse(content[0]!.text!).frameSampleOnly,true);
 assert.equal(JSON.parse(content[0]!.text!).totalSourceFrames,64);
 assert.equal(JSON.parse(content[0]!.text!).sampledFrames,16);
 assert.equal(result.usage.provider,"openai");
});
test("OpenAI cost estimate is conservative about missing tokens and cache bounds",()=>{
 assert.equal(estimatePdvOpenAiCostUsd(200,100,30),.000026);
 // Last live OpenAI pilot: 5,760 input + 40 output tokens; Luna should cost
 // about US$0.000596, versus US$0.0045 for GPT-5.4 Mini (uncached).
 assert.equal(estimatePdvOpenAiCostUsd(5760,0,40),.000596);
 assert.equal(estimatePdvOpenAiCostUsd(200,300,30),null);
 assert.equal(estimatePdvOpenAiCostUsd(-1,0,5),null);
 assert.equal(selectPdvVisionFrameIndices(2).length,2);
 assert.throws(()=>selectPdvVisionFrameIndices(65),/frame_limit_invalid/);
});
