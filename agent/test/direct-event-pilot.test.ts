import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {directEventPilotScope,tryDirectEventPilot} from "../src/v102/direct-event-pilot";
import {ApiError} from "../src/api";
const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const scope={organizationId:id(1),cameraId:id(2),agentId:id(3),storageOrigin:"https://project.supabase.co",expiresAt:new Date(Date.now()+3600000).toISOString()};
const bytes=Buffer.alloc(1024,42),sha=createHash("sha256").update(bytes).digest("hex");
const envelope={eventId:id(4),sessionId:null,startedAt:new Date().toISOString(),endedAt:new Date().toISOString(),localMetrics:{},frames:[{label:"start",imageBase64:bytes.toString("base64"),byteSize:bytes.length,capturedAt:new Date().toISOString(),width:640,height:480}]};
const ticket={ok:true,directGrantId:id(5),confirmUntil:new Date(Date.now()+60000).toISOString(),uploads:[{label:"start",url:scope.storageOrigin+"/storage/v1/object/upload/sign/event-keyframe-staging/"+[scope.organizationId,scope.cameraId,scope.agentId,envelope.eventId,id(5),"start-"+sha+".jpg"].join("/")+"?token=fake"}]};
const ack={ok:true,duplicate:false,pending:true,analysisJobId:id(6)};
test("local pilot is explicit Linux-only, exact camera, trusted production API, expires",()=>{
 const env={MONITORIA_DIRECT_EVENT_PILOT_ENABLED:"1",MONITORIA_DIRECT_EVENT_PILOT_SCOPE:JSON.stringify(scope)};
 assert.deepEqual(directEventPilotScope(scope.cameraId,"https://monitoria.cam","linux",env),scope);
 assert.equal(directEventPilotScope(scope.cameraId,"https://monitoria.cam","win32",env),null);
 assert.equal(directEventPilotScope(id(8),"https://monitoria.cam","linux",env),null);
 assert.equal(directEventPilotScope(scope.cameraId,"https://foreign.test","linux",env),null);
 assert.equal(directEventPilotScope(scope.cameraId,"https://monitoria.cam","linux",{}),null);
});
test("manifest only, exact original bytes PUT without auth, then confirm same event",async()=>{
 const calls:Array<{path:string,body:unknown}>=[];
 const request=async(path:string,body:unknown)=>{calls.push({path,body});return calls.length===1?ticket:ack;};
 let puts=0;
 const put:typeof fetch=async(input,init)=>{
  puts++;assert.equal(String(input),ticket.uploads[0]!.url);assert.equal(init?.method,"PUT");assert.equal(init?.redirect,"error");
  assert.deepEqual(init?.headers,{"x-upsert":"false"});
  const f=(init?.body as FormData).get("file") as Blob;assert.deepEqual(Buffer.from(await f.arrayBuffer()),bytes);
  return new Response(null,{status:200});
 };
 assert.deepEqual(await tryDirectEventPilot(scope,envelope,request,put),ack);
 assert.equal(puts,1);
 const m=calls[0]!.body as {frames:Array<Record<string,unknown>>};
 assert.equal(m.frames[0]?.sha256,sha);assert.equal("imageBase64" in m.frames[0]!,false);
 assert.deepEqual(calls[1]!.body,{eventId:envelope.eventId,directGrantId:ticket.directGrantId});
});
test("foreign or mismatched ticket rejects all uploads, fallback preserves event bytes",async()=>{
 const mismatches=[ticket.uploads[0]!.url.replace(scope.storageOrigin,"https://evil.test"),ticket.uploads[0]!.url.replace(sha,"0".repeat(64)),ticket.uploads[0]!.url.replace("?token=fake","")];
 for(const url of mismatches){
  const request=async()=>({...ticket,uploads:[{label:"start",url}]});
  assert.equal(await tryDirectEventPilot(scope,envelope,request,async()=>assert.fail("must not PUT")),null);
  assert.equal(envelope.frames[0]!.imageBase64,bytes.toString("base64"));
 }
});
test("incomplete PUT or lost confirm falls back; explicit 401/403 is NOT bypassed",async()=>{
 let calls=0;
 const request=async()=>{calls++;if(calls===1)return ticket;throw new Error("network timeout");};
 assert.equal(await tryDirectEventPilot(scope,envelope,request,async()=>new Response(null,{status:500})),null);
 assert.equal(calls,1);
 calls=0;assert.equal(await tryDirectEventPilot(scope,envelope,request,async()=>new Response(null,{status:200})),null);assert.equal(calls,2);
 for(const status of [401,403])await assert.rejects(tryDirectEventPilot(scope,envelope,async()=>{throw new ApiError("denied",status,"invalid_agent_camera");},async()=>assert.fail("must not PUT")),ApiError);
});
test("production opt-in is persistent, explicitly listed, Linux-only and fail-closed",()=>{
 const {expiresAt:_expiry,...stable}=scope;
 const config=(scopes:unknown,enabled="1")=>({MONITORIA_DIRECT_EVENT_PRODUCTION_ENABLED:enabled,MONITORIA_DIRECT_EVENT_PRODUCTION_SCOPES:JSON.stringify(scopes)});
 assert.deepEqual(directEventPilotScope(stable.cameraId,"https://monitoria.cam","linux",config([stable]),Date.now()+365*86400000),stable);
 assert.equal(directEventPilotScope(stable.cameraId,"https://monitoria.cam","linux",config([stable],"0")),null);
 assert.equal(directEventPilotScope(id(8),"https://monitoria.cam","linux",config([stable])),null);
 assert.equal(directEventPilotScope(stable.cameraId,"https://monitoria.cam","win32",config([stable])),null);
 for(const invalid of [[stable,stable],[{...stable,storageOrigin:"http://project.supabase.co"}],[{...stable,expiresAt:new Date().toISOString()}],[{...stable,agentId:null}]]){
  assert.equal(directEventPilotScope(stable.cameraId,"https://monitoria.cam","linux",config(invalid)),null);
 }
});

test("a valid old pilot and production scopes coexist; expiry does not disable production",()=>{
 const {expiresAt:_expiry,...stable}=scope;
 const other={...stable,cameraId:id(8)};
 const env={MONITORIA_DIRECT_EVENT_PILOT_ENABLED:"1",MONITORIA_DIRECT_EVENT_PILOT_SCOPE:JSON.stringify(scope),
 MONITORIA_DIRECT_EVENT_PRODUCTION_ENABLED:"1",MONITORIA_DIRECT_EVENT_PRODUCTION_SCOPES:JSON.stringify([other])};
 assert.deepEqual(directEventPilotScope(scope.cameraId,"https://monitoria.cam","linux",env),scope);
 assert.deepEqual(directEventPilotScope(other.cameraId,"https://monitoria.cam","linux",env),other);
 assert.deepEqual(directEventPilotScope(other.cameraId,"https://monitoria.cam","linux",env,Date.now()+50*3600000),other);
});

test("5D.2 Windows only accepts its own explicit allowlist and MonitorIA storage",()=>{
 const {organizationId,cameraId,agentId}=scope;
 const item={organizationId,cameraId,agentId,storageOrigin:"https://xwejfayeackbrilipgrj.supabase.co"};
 const api="https://monitoria.cam";
 const config={MONITORIA_DIRECT_EVENT_WINDOWS_ENABLED:"1",MONITORIA_DIRECT_EVENT_WINDOWS_SCOPES:JSON.stringify([item])};
 assert.deepEqual(directEventPilotScope(cameraId,api,"win32",config),item);
 assert.equal(directEventPilotScope(cameraId,api,"linux",config),null);
 assert.equal(directEventPilotScope(id(7),api,"win32",config),null);
 assert.equal(directEventPilotScope(cameraId,api,"win32",{...config,MONITORIA_DIRECT_EVENT_WINDOWS_ENABLED:"0"}),null);
 assert.equal(directEventPilotScope(cameraId,api,"win32",{...config,MONITORIA_DIRECT_EVENT_WINDOWS_SCOPES:JSON.stringify([{...item,storageOrigin:"https://foreign.test"}])}),null);
 assert.equal(directEventPilotScope(cameraId,api,"win32",{MONITORIA_DIRECT_EVENT_PRODUCTION_ENABLED:"1",MONITORIA_DIRECT_EVENT_PRODUCTION_SCOPES:JSON.stringify([item])}),null);
});
