import test from "node:test";
import assert from "node:assert/strict";
import type OpenAI from "openai";
import {analyzePdvTemporalSequence} from "../src/vision/pdv-temporal-provider";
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
 assert.equal(calls,1);assert.equal(result.status,"completed");assert.equal(result.usage.inputTokens,200);assert.equal(result.usage.estimatedCostUsd,.0001);
 assert.equal(body.stream,false);assert.equal(body.messages[1].content.filter((p:any)=>p.type==="image_url").length,2);
 assert.doesNotMatch(body.messages[1].content[0].text,/registeredUnits|sales|receipt|saleId/);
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
