import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createGatewayTransport} from "../src/avisos/transports";
import {gatewayEnvelope,gatewayDigest,reconcileGatewayBatch} from "../src/avisos/gateway-client";
import {MonitoriaNotificationSchema,verifyMonitoriaSignature,AVISO_LABELS} from "../src/avisos/gateway-notification-contract";
import {MonitoriaResultSchema,monitoriaResultSignature,verifyMonitoriaQuerySignature} from "../src/avisos/gateway-result-contract";
import {AVISO_KINDS} from "../src/avisos/rule-catalog";
import type{SendPermit}from"../src/avisos/processor";
const fixture=JSON.parse(readFileSync("test/fixtures/monitoria-avisos-v1.json","utf8")),m=fixture.message;
const secret="synthetic-only-integration-key-over-thirty-two-characters",now=()=>Date.parse("2026-10-15T12:01:00.000Z");
const permit:SendPermit={dispatchId:m.messageId,idempotencyKey:m.messageId,claimToken:m.messageId,channel:m.channel,destination:m.phoneE164,receiptId:m.evidenceReceiptId,
 organizationId:m.organizationId,ruleId:m.ruleId,alertCode:m.alertCode,cameraId:m.cameraId,observedAt:m.lastObservedAt,consentReference:m.consentReference,appId:null,origin:null};
/** Ports are simulated here; SQL financial/CAS/tenant tests run separately on PG17.6. */
function harness(options:{lost?:boolean;status?:number;unsigned?:boolean;proof?:Record<string,unknown>;failCommit?:boolean}={}){
 let body="",digest="",posted=false,postCount=0,queryCount=0,settlements=0,applyCount=0;let state="sending";
 const db={async rpc(name:string,args?:Record<string,unknown>){
  if(name==="aviso_gateway_prepare"){body=String(args?.p_body);digest=gatewayDigest(body);return {data:{requestDigest:digest},error:null};}
  if(name==="aviso_gateway_post_once"){if(posted)return {data:null,error:null};posted=true;return {data:{body,requestDigest:digest},error:null};}
  if(name==="aviso_gateway_pending")return {data:[{dispatchId:m.messageId,claimToken:m.messageId,organizationId:m.organizationId,channel:m.channel,requestDigest:digest}],error:null};
  if(name==="aviso_gateway_apply_result"){
   applyCount++;if(options.failCommit)return {data:null,error:Error("synthetic-commit-failure")};
   const r=MonitoriaResultSchema.parse(JSON.parse(String(args?.p_result)));
   if(!["accepted","refunded"].includes(state)){
    if(r.state==="accepted"){settlements++;state="accepted";}else if(r.state==="rejected"){state="refunded";}else state="manual_review";
   }
   return {data:{status:state},error:null};
  }
  throw Error("unexpected_rpc:"+name);
 }};
 const fetcher:typeof fetch=async(url,init)=>{
  const headers=new Headers(init?.headers),raw=String(init?.body),id=headers.get("x-monitoria-request-id")!,timestamp=headers.get("x-monitoria-timestamp")!,received=headers.get("x-monitoria-signature")!;
  if(String(url).endsWith("/result")){
   queryCount++;assert.ok(verifyMonitoriaQuerySignature({secret,timestamp,messageId:id,rawBody:raw,received,now:now()}));
   const query=JSON.parse(raw);assert.equal(query.requestDigest,digest);
   if(options.status && options.status!==200)return Response.json({error:"synthetic"},{status:options.status});
   const proof={...fixture.resultAccepted,...options.proof,requestDigest:digest};
   const text=JSON.stringify(proof),ts=String(Math.floor(now()/1000));
   return new Response(text,{headers:options.unsigned?{}:{"x-monitoria-result-timestamp":ts,"x-monitoria-result-signature":monitoriaResultSignature(secret,ts,id,text)}});
  }
  postCount++;assert.ok(verifyMonitoriaSignature({secret,timestamp,messageId:id,rawBody:raw,received,now:now()}));
  MonitoriaNotificationSchema.parse(JSON.parse(raw));if(options.lost)throw Error("response_lost_after_acceptance");
  return Response.json({ok:true,arbitrary:true}); // Deliberately NOT a proof.
 };
 return {db,fetcher,stats:()=>({postCount,queryCount,settlements,applyCount,state})};
}
test("same shared fixture, canonical code/camera/time and exact catalog labels",()=>{
 const e=gatewayEnvelope(permit,secret,now());assert.deepEqual(JSON.parse(e.body),m);assert.equal(gatewayDigest(e.body),fixture.query.requestDigest);
 // The local recovery aviso has no paid-gateway contract. The PDV estimate
 // uses a shorter label for the approved template variable {{1}}.
 const messageLabels:Record<string,string>={pdv_item_difference:'Possível diferença no caixa (estimativa visual)'};
 assert.equal(Object.hasOwn(AVISO_LABELS,"vip_mosaic_recovered"),false);
 assert.deepEqual(Object.entries(AVISO_LABELS),AVISO_KINDS.filter(k=>k.code!=="vip_mosaic_recovered")
  .map(k=>[k.code,messageLabels[k.code]??k.label]));
 assert.equal("title" in JSON.parse(e.body),false);assert.equal("cameraName" in JSON.parse(e.body),false);
 assert.throws(()=>MonitoriaNotificationSchema.parse({...m,title:"arbitrary"}));
});
test("12 competing senders, one POST and one ledger settlement via signed durable query",async()=>{
 const h=harness({lost:true}),t=createGatewayTransport({approved:true,secret,db:h.db,fetch:h.fetcher,now});
 const results=await Promise.all(Array.from({length:12},()=>t.send(permit,new AbortController().signal)));
 assert.ok(results.every(r=>r.outcome==="reconciled"));assert.equal(h.stats().postCount,1);assert.equal(h.stats().settlements,1);assert.ok(h.stats().queryCount>=1);
});
test("query-only recovery never resends and can settle acceptance after lost response",async()=>{
 const h=harness({lost:true,failCommit:true});await createGatewayTransport({approved:true,secret,db:h.db,fetch:h.fetcher,now}).send(permit,new AbortController().signal);
 assert.equal(h.stats().settlements,0);const before=h.stats().postCount;
 await reconcileGatewayBatch({enabled:true,db:h.db,secret,fetch:h.fetcher,now});assert.equal(h.stats().postCount,before);
});
test("HTTP statuses/unsigned acceptance/404 never release or consume",async()=>{
 for(const options of [{status:404},{status:409},{status:503},{unsigned:true}]){
  const h=harness(options);await createGatewayTransport({approved:true,secret,db:h.db,fetch:h.fetcher,now}).send(permit,new AbortController().signal);
  assert.equal(h.stats().applyCount,0);assert.equal(h.stats().settlements,0);
 }
});
test("signed wrong tenant/channel and malformed state are not settlement proofs",async()=>{
 for(const proof of [{organizationId:m.messageId},{channel:"sms"},{providerMessageId:null},{state:"rejected",reasonCode:null}]){
  const h=harness({proof});await createGatewayTransport({approved:true,secret,db:h.db,fetch:h.fetcher,now}).send(permit,new AbortController().signal);assert.equal(h.stats().applyCount,0);
 }
});
test("in-progress/unknown retain capacity; authenticated definitive rejection may release",async()=>{
 for(const state of ["in_progress","ack_unknown","rejected"]){
  const h=harness({proof:{state,providerMessageId:null,reasonCode:state==="rejected"?"provider_rejected":null}});
  await createGatewayTransport({approved:true,secret,db:h.db,fetch:h.fetcher,now}).send(permit,new AbortController().signal);
  assert.equal(h.stats().settlements,0);assert.equal(h.stats().state,state==="rejected"?"refunded":"manual_review");
 }
});

test("signed result accepts actual Meta base64-padded wamid and never repeats a POST",async()=>{
 const wamid="wamid.HBgLNTUxMTk5OTk5OTk5VAgASGBQA==";
 assert.equal(MonitoriaResultSchema.safeParse({...fixture.resultAccepted,providerMessageId:wamid}).success,true);
 assert.equal(MonitoriaResultSchema.safeParse({...fixture.resultAccepted,providerMessageId:"wamid.bad?query"}).success,false);
 const h=harness({lost:true,proof:{providerMessageId:wamid}});
 const t=createGatewayTransport({approved:true,secret,db:h.db,fetch:h.fetcher,now});
 const r=await t.send(permit,new AbortController().signal);
 assert.equal(r.outcome,"reconciled");
 assert.equal(h.stats().postCount,1);
 assert.equal(h.stats().settlements,1);
});
