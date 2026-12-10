import test from "node:test";
import assert from "node:assert/strict";
import type OpenAI from "openai";
import {analyzePdvTemporalSequence,PDV_OPENAI_VISION_MODEL,PDV_COUNTER_PROMPT_VERSION,PDV_COUNTER_PROMPT,selectPdvVisionFrameIndices,selectContinuousEvidenceIndices,estimatePdvOpenAiCostUsd} from "../src/vision/pdv-temporal-provider";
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
 assert.equal(PDV_COUNTER_PROMPT_VERSION,"counter-items-v4");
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

test("64 server-authorized frames are sampled to 24 with immutable evidence identifiers and no complete-coverage claim",async()=>{
 const idFor=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
 const frames=Array.from({length:64},(_,i)=>({evidenceId:idFor(i+1),sequence:i,offsetMs:i*100}));
 const clip={...sequence,endedAt:"2026-10-28T12:00:06.400Z",coverage:{sessionComplete:false,maximumGapMs:100},frames};
 const inputs=frames.map(f=>({evidenceId:f.evidenceId,dataUrl:image}));
 const indices=selectPdvVisionFrameIndices(64);
 assert.equal(indices.length,24);assert.equal(indices[0],0);assert.equal(indices[23],63);
 let request:any;
 const result=await analyzePdvTemporalSequence(clip,inputs,{client:client(async body=>{request=body;return response();})});
 assert.equal(result.status,"completed");
 const content=request.messages[1].content as Array<{type:string;text?:string;image_url?:{url:string;detail:string}}>;
 assert.equal(content.filter(c=>c.type==="image_url").length,24);
 assert.equal(content.filter(c=>c.type==="image_url").every(c=>c.image_url?.detail==="low"),true);
 assert.deepEqual(content.filter(c=>c.type==="text").slice(1).map(c=>JSON.parse(c.text!).evidenceId),indices.map(i=>frames[i]!.evidenceId));
 assert.equal(JSON.parse(content[0]!.text!).frameSampleOnly,true);
 assert.equal(JSON.parse(content[0]!.text!).totalSourceFrames,64);
 assert.equal(JSON.parse(content[0]!.text!).sampledFrames,24);
 assert.equal(result.usage.provider,"openai");
});
test("irregular fiscal sampling follows real timestamps without inventing coverage",async()=>{
 const offsets=[0,10,20,30,40,50,60,70,1000,2000,3000,4000];
 assert.deepEqual(selectPdvVisionFrameIndices(offsets.length,5,offsets),[0,8,9,10,11]);
 assert.throws(()=>selectPdvVisionFrameIndices(12,5,[0,0,...offsets.slice(2)]),/frame_limit_invalid/);
 const ids=offsets.map((_,i)=>`00000000-0000-4000-8000-${String(i+1).padStart(12,"0")}`);
 const frames=offsets.map((offsetMs,i)=>({evidenceId:ids[i]!,sequence:i,offsetMs}));
 const sampledSequence={...sequence,endedAt:"2026-10-28T12:00:04.000Z",
   coverage:{sessionComplete:false,maximumGapMs:1000},frames};
 const items=frames.map(frame=>({evidenceId:frame.evidenceId,dataUrl:image}));
 let payload:any;
 const result=await analyzePdvTemporalSequence(sampledSequence,items,{client:client(async body=>{payload=body;return response();})});
 assert.equal(result.status,"completed");
 const sent=payload.messages[1].content.filter((part:any)=>part.type==="text").slice(1).map((part:any)=>JSON.parse(part.text).evidenceId);
 // All source images fit this small case; original order and incomplete coverage remain.
 assert.deepEqual(sent,ids);
 assert.equal(JSON.parse(payload.messages[1].content[0].text).frameSampleOnly,true);
 assert.equal(JSON.parse(payload.messages[1].content[0].text).coverage.sessionComplete,false);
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

test("short frame references map to immutable IDs and validated snapshot survives invalid trajectory citations",async()=>{
 const valid={version:1,sessionActivity:"checkout",uncertainties:[],tracks:[{trackId:"t",probableClass:"bottle_or_can",confidence:.9,movements:[{movement:"on_counter",confidence:.9,evidenceIds:["1","2"]}]}],counterSnapshots:[{frameNumber:1,visibleItems:8,confidence:.95},{frameNumber:2,visibleItems:8,confidence:.95}]};
 const result=await analyzePdvTemporalSequence(sequence,images,{client:client(async()=>response(valid))});
 assert.equal(result.status,"completed");
 assert.deepEqual(result.result?.tracks[0]?.movements[0]?.evidenceIds,[id,second]);
 assert.deepEqual(result.result?.counterSnapshots?.map(s=>s.evidenceId),[id,second]);
 const invalid={...valid,tracks:[{...valid.tracks[0],movements:[{...valid.tracks[0]!.movements[0],evidenceIds:["1","99"]}]}]};
 const salvaged=await analyzePdvTemporalSequence(sequence,images,{client:client(async()=>response(invalid))});
 assert.equal(salvaged.status,"completed");assert.deepEqual(salvaged.result?.tracks,[]);assert.equal(salvaged.result?.counterSnapshots?.length,2);
});

test("excluded personal objects use sampled evidence and low confidence or foreign frames are discarded",async()=>{
 const result=await analyzePdvTemporalSequence(sequence,images,{client:client(async()=>response({...output,excludedObjects:[
  {kind:"phone",frameNumber:1,confidence:.95},{kind:"payment_card",frameNumber:2,confidence:.91},{kind:"keys",frameNumber:3,confidence:.95},{kind:"wallet",frameNumber:1,confidence:.4}
 ]}))});
 assert.equal(result.status,"completed");assert.deepEqual(result.result?.excludedObjects?.map(o=>[o.kind,o.evidenceId]),[["phone",id],["payment_card",second]]);
});


test("opt-in continuous checkout sends all 64 chronological frames, including late evidence",async()=>{
 const frames=Array.from({length:64},(_,i)=>({evidenceId:`00000000-0000-4000-8000-${String(i+1).padStart(12,"0")}`,sequence:i,offsetMs:i*100}));
 const clip={...sequence,endedAt:"2026-10-28T12:00:06.400Z",coverage:{sessionComplete:false,maximumGapMs:100},frames};
 const inputs=frames.map((f,i)=>({evidenceId:f.evidenceId,dataUrl:"data:image/jpeg;base64,"+Buffer.from([255,216,255,224,0,i,255,217]).toString("base64")}));
 let calls=0,body:any;
 const result=await analyzePdvTemporalSequence(clip,inputs,{continuousPassage:true,client:client(async request=>{
  calls++;body=request;return response({version:1,sessionActivity:"checkout",uncertainties:[],tracks:[{trackId:"last-product",probableClass:"packaged_item",confidence:.95,movements:[{movement:"presented",confidence:.92,evidenceIds:["63","64"]}]}],counterSnapshots:[{frameNumber:63,visibleItems:1,confidence:.95},{frameNumber:64,visibleItems:1,confidence:.95}]});
 })});
 assert.equal(calls,1);
 assert.equal(body.reasoning_effort,"low");
 assert.equal(body.max_completion_tokens,4096);
 assert.equal(body.messages[1].content.filter((p:any)=>p.type==="image_url").length,64);
 assert.ok(body.messages[1].content.filter((p:any)=>p.type==="image_url").every((p:any)=>p.image_url.detail==="high"));
 assert.match(body.messages[0].content,/Modo passagem contínua/);
 assert.match(body.messages[0].content,/Não exija que ela fique parada no balcão/);
 assert.match(body.messages[0].content,/Use presented para apresentação ou manuseio claramente visível/);
 assert.match(body.messages[0].content,/Separe a confiança na identidade daquele produto da cobertura global da venda/);
 assert.match(body.messages[0].content,/Você NÃO recebe cupom fiscal/);
 assert.doesNotMatch(body.messages[0].content,/Conte cada PRODUTO FÍSICO DISTINTO visível SOBRE O BALCÃO/);
 assert.equal(result.status,"completed");
 assert.deepEqual(result.result?.tracks[0]?.movements[0]?.evidenceIds,[frames[62]!.evidenceId,frames[63]!.evidenceId]);
 assert.deepEqual(result.result?.counterSnapshots?.map(s=>s.evidenceId),[frames[62]!.evidenceId,frames[63]!.evidenceId]);
});

test("continuous selection removes only identical consecutive interiors, retains brief products and real gaps",()=>{
 assert.deepEqual(selectContinuousEvidenceIndices(["empty","empty","empty","item","empty","empty","empty","other","other","other"]),[0,2,3,4,6,7,9]);
 assert.deepEqual(selectContinuousEvidenceIndices(["same","same","same","same"]),[0,3]);
 assert.deepEqual(selectContinuousEvidenceIndices(["A","B","A","B"]),[0,1,2,3]);
});

test("continuous references enumerate only the actual sample and never reinterpret missing frames",async()=>{
 const frames=Array.from({length:4},(_,i)=>({evidenceId:`00000000-0000-4000-8000-${String(i+1).padStart(12,"0")}`,sequence:i,offsetMs:i*100}));
 const clip={...sequence,endedAt:"2026-10-28T12:00:00.400Z",coverage:{sessionComplete:false,maximumGapMs:100},frames};
 const input=frames.map(f=>({evidenceId:f.evidenceId,dataUrl:image}));
 let request:any;
 const result=await analyzePdvTemporalSequence(clip,input,{continuousPassage:true,client:client(async body=>{request=body;return response({version:1,sessionActivity:"checkout",uncertainties:[],tracks:[{trackId:"t",probableClass:"packaged_item",confidence:.9,movements:[{movement:"presented",confidence:.9,evidenceIds:["1","2"]}]}]});})});
 assert.equal(result.status,"completed");assert.deepEqual(result.result?.tracks[0]?.movements[0]?.evidenceIds,[frames[0]!.evidenceId,frames[3]!.evidenceId]);
 const parts=request.messages[1].content.filter((p:any)=>p.type==="text").slice(1).map((p:any)=>JSON.parse(p.text));
 assert.deepEqual(parts,[{frameNumber:1,offsetMs:0},{frameNumber:2,offsetMs:300}]);
 const schema=JSON.stringify(request.response_format.json_schema.schema);
 assert.match(schema,/"enum":\["1","2"\]/);
 const bad=await analyzePdvTemporalSequence(clip,input,{continuousPassage:true,client:client(async()=>response({version:1,sessionActivity:"checkout",uncertainties:[],tracks:[{trackId:"t",probableClass:"packaged_item",confidence:.9,movements:[{movement:"presented",confidence:.9,evidenceIds:["1","3"]}]}]}))});
 assert.equal(bad.reason,"invalid_citations");
});

test("attended checkout corroborates distinct products with actual sampled references, never a second model call",async()=>{
 const distinctImages=[images[0]!,{...images[1]!,dataUrl:"data:image/jpeg;base64,"+Buffer.from([255,216,255,224,0,3,255,217]).toString("base64")}];
 const tracks=["a","b","c"].map(trackId=>({trackId,probableClass:"packaged_item",confidence:.92,movements:[{movement:"presented",confidence:.89,evidenceIds:["1","2"]}]}));
 const group={trackIds:["a","b","c"],evidenceIds:["1","2"],confidence:.94};
 const observed={version:1,sessionActivity:"checkout",uncertainties:["camera_angle"],tracks,distinctTrackGroups:[group]};
 let calls=0;
 const valid=await analyzePdvTemporalSequence(sequence,distinctImages,{continuousPassage:true,client:client(async body=>{
  calls++;
  assert.match(body.messages[0].content,/supermercado convencional com operador de caixa/);
  assert.match(body.messages[0].content,/Não espere que a compra inteira fique acumulada no balcão/);
  assert.ok(body.response_format.json_schema.schema.properties.distinctTrackGroups);
  return response(observed);
 })});
 assert.equal(calls,1);
 assert.equal(valid.status,"completed");
 assert.deepEqual(valid.result?.distinctTrackGroups,[{...group,evidenceIds:[id,second]}]);
 for(const badGroup of [
  {...group,evidenceIds:["1","1"]},
  {...group,evidenceIds:["1","3"]},
  {...group,trackIds:["a","a"]},
  {...group,trackIds:["a","unknown-track"]},
  {...group,confidence:.84},
 ]){
  const rejected=await analyzePdvTemporalSequence(sequence,distinctImages,{continuousPassage:true,client:client(async()=>response({...observed,distinctTrackGroups:[badGroup]}))});
  assert.equal(rejected.status,"completed");
  assert.equal(rejected.result?.distinctTrackGroups,undefined);
  assert.equal(rejected.result?.tracks.length,3);
 }
 const identical=await analyzePdvTemporalSequence(sequence,images,{continuousPassage:true,client:client(async()=>response(observed))});
 assert.equal(identical.result?.distinctTrackGroups,undefined);
 const legacy=await analyzePdvTemporalSequence(sequence,distinctImages,{client:client(async body=>{
  assert.equal(body.messages[0].content,PDV_COUNTER_PROMPT);
  assert.equal(body.response_format.json_schema.schema.properties.distinctTrackGroups,undefined);
  return response({version:1,sessionActivity:"checkout",uncertainties:[],tracks});
 })});
 assert.equal(legacy.status,"completed");
 assert.equal(legacy.result?.distinctTrackGroups,undefined);
});

test("continuous appearance evidence is an explicitly separate estimate with actual frame IDs",async()=>{
 const observed={version:1,sessionActivity:"checkout",tracks:[],uncertainties:["fast_motion"],possibleProductSnapshots:[
  {frameNumber:1,possibleItems:3,confidence:.88},
  {frameNumber:1,possibleItems:8,confidence:.91},
  {frameNumber:2,possibleItems:7,confidence:.60},
 ]};
 let calls=0;
 const result=await analyzePdvTemporalSequence(sequence,images,{continuousPassage:true,client:client(async body=>{
  calls++;assert.ok(body.response_format.json_schema.schema.properties.possibleProductSnapshots);
  assert.match(body.messages[0].content,/não de trajetória confirmada/);
  return response(observed);
 })});
 assert.equal(calls,1);assert.equal(result.status,"completed");
 assert.deepEqual(result.result?.possibleProductSnapshots,[{evidenceId:id,possibleItems:3,confidence:.88}]);
 assert.deepEqual(result.result?.tracks,[]);assert.deepEqual(result.result?.counterSnapshots,[]);
 const uncertain=await analyzePdvTemporalSequence(sequence,images,{continuousPassage:true,client:client(async()=>response({...observed,sessionActivity:"uncertain"}))});
 assert.equal(uncertain.result?.possibleProductSnapshots,undefined);
 const legacy=await analyzePdvTemporalSequence(sequence,images,{client:client(async body=>{
  assert.equal(body.response_format.json_schema.schema.properties.possibleProductSnapshots,undefined);
  return response({version:1,sessionActivity:"checkout",tracks:[],uncertainties:[]});
 })});
 assert.equal(legacy.result?.possibleProductSnapshots,undefined);
});

test("unpackaged merchandise is supported only in the attended provider contract",async()=>{
 const observed={version:1,sessionActivity:"checkout",uncertainties:[],tracks:[{trackId:"cup",probableClass:"other_merchandise",confidence:.91,movements:[{movement:"presented",confidence:.9,evidenceIds:["1","2"]}]}]};
 const result=await analyzePdvTemporalSequence(sequence,images,{continuousPassage:true,client:client(async body=>{
  assert.match(body.messages[0].content,/other_merchandise/);
  assert.match(JSON.stringify(body.response_format.json_schema.schema),/other_merchandise/);
  return response(observed);
 })});
 assert.equal(result.status,"completed");assert.equal(result.result?.tracks[0]?.probableClass,"other_merchandise");
 const legacy=await analyzePdvTemporalSequence(sequence,images,{client:client(async body=>{
  assert.doesNotMatch(JSON.stringify(body.response_format.json_schema.schema),/other_merchandise/);
  return response(observed);
 })});
 assert.equal(legacy.status,"inconclusive");
});

test("attended physical type hints cite two distinct images of an existing track and never use fiscal names",async()=>{
 const distinct=[images[0]!,{...images[1]!,dataUrl:"data:image/jpeg;base64,"+Buffer.from([255,216,255,224,0,3,255,217]).toString("base64")}];
 const track={trackId:"t",probableClass:"other_merchandise",confidence:.9,movements:[{movement:"presented",confidence:.9,evidenceIds:["1","2"]}]};
 const hint={trackId:"t",kind:"mug",evidenceIds:["1","2"],confidence:.91};
 const observed={version:1,sessionActivity:"checkout",tracks:[track],uncertainties:[],productTypeHints:[hint]};
 let calls=0;
 const good=await analyzePdvTemporalSequence(sequence,distinct,{continuousPassage:true,client:client(async body=>{
  calls++;
  assert.ok(body.response_format.json_schema.schema.properties.productTypeHints);
  assert.doesNotMatch(JSON.stringify(body.messages[1].content[0]),/registeredUnits|fiscalDetails|productCode|saleId/);
  return response(observed);
 })});
 assert.equal(calls,1);assert.equal(good.status,"completed");
 assert.deepEqual(good.result?.productTypeHints,[{...hint,evidenceIds:[id,second]}]);
 for(const invalid of [[{...hint,evidenceIds:["1","1"]}],[{...hint,evidenceIds:["1","3"]}],[{...hint,trackId:"not-in-track"}],[{...hint,confidence:.7}],[hint,{...hint,kind:"cup"}]]){
  const result=await analyzePdvTemporalSequence(sequence,distinct,{continuousPassage:true,client:client(async()=>response({...observed,productTypeHints:invalid}))});
  assert.equal(result.status,"completed");assert.equal(result.result?.productTypeHints,undefined);assert.deepEqual(result.result?.tracks,good.result?.tracks);
 }
 const identical=await analyzePdvTemporalSequence(sequence,images,{continuousPassage:true,client:client(async()=>response(observed))});
 assert.equal(identical.result?.productTypeHints,undefined);
 const legacy=await analyzePdvTemporalSequence(sequence,distinct,{client:client(async body=>{
  assert.equal(body.response_format.json_schema.schema.properties.productTypeHints,undefined);return response(output);
 })});
 assert.equal(legacy.status,"completed");
});
