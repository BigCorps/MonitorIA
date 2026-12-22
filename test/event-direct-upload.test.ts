import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {directAdmissionScope,directUploadEnabled,directPilotScope,checkedDirectStorageUrl,readVerifiedDirectFrame,readBoundedDirectJson} from "../src/lib/event-direct-upload";
import type {AuthenticatedAgentCamera} from "../src/lib/agent-camera";
const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const now=Date.parse("2026-12-18T20:00:00Z");
const scope={organizationId:id(1),cameraId:id(2),agentId:id(3),expiresAt:new Date(now+3600000).toISOString()};
const auth={camera:{id:id(2),organizationId:id(1)},agent:{id:id(3),organizationId:id(1),platform:"linux"}} as AuthenticatedAgentCamera;
const env=(s:unknown=scope,enabled="1")=>({MONITORIA_EVENT_DIRECT_PILOT_SCOPE:JSON.stringify(s),MONITORIA_EVENT_DIRECT_PILOT_ENABLED:enabled});
test("pilot is disabled by default, exact Linux org/Agent/camera only, expiring",()=>{
 assert.equal(directPilotScope(auth,true,now,env(scope,"0")),null);
 assert.deepEqual(directPilotScope(auth,true,now,env()),scope);
 assert.equal(directPilotScope(auth,true,now,env({...scope,cameraId:id(99)})),null);
 assert.equal(directPilotScope({...auth,agent:{...auth.agent,platform:"win32"}},true,now,env()),null);
 assert.equal(directPilotScope(auth,true,now,env({...scope,expiresAt:new Date(now-1).toISOString()})),null);
 assert.equal(directPilotScope(auth,true,now,env({...scope,expiresAt:new Date(now+49*3600000).toISOString()})),null);
 assert.equal(directPilotScope(auth,true,now,env([scope])),null);
 assert.deepEqual(directPilotScope(auth,false,now,env(scope,"0")),scope); // cleanup remains possible
});
test("only exact staging URLs minted by the configured HTTPS Storage origin accepted",()=>{
 const path="a/b/file.jpg",origin="https://project.supabase.co";
 const url=origin+"/storage/v1/object/upload/sign/event-keyframe-staging/"+path+"?token=fake";
 assert.equal(checkedDirectStorageUrl(url,"upload",path,origin).toString(),url);
 for(const bad of [url.replace(origin,"https://foreign.test"),url.replace("event-keyframe-staging","event-keyframes"),url.replace(path,"a/b/foreign.jpg"),url.replace("?token=fake",""),url+"#frag"])
   assert.throws(()=>checkedDirectStorageUrl(bad,"upload",path,origin),/direct_upload_fallback/);
 assert.throws(()=>checkedDirectStorageUrl(url,"read",path,origin));
});
test("actual stream size, MIME and hash are checked before returning success",async()=>{
 const bytes=Buffer.alloc(1024,42);bytes[0]=255;bytes[1]=216;bytes[1022]=255;bytes[1023]=217;
 const frame={label:"start" as const,capturedAt:"2026-12-18T20:00:00.000Z",width:640,height:480,byteSize:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")};
 const make=(data:Uint8Array,typ="image/jpeg",length?:string)=>new Response(Buffer.from(data),{headers:{"content-type":typ,...(length?{"content-length":length}:{})}});
 await readVerifiedDirectFrame(make(bytes),frame);
 await assert.rejects(readVerifiedDirectFrame(make(bytes.subarray(0,1023)),frame));
 await assert.rejects(readVerifiedDirectFrame(make(Buffer.concat([bytes,Buffer.from([1])])),frame));
 await assert.rejects(readVerifiedDirectFrame(make(bytes,"image/png"),frame));
 await assert.rejects(readVerifiedDirectFrame(make(bytes,"image/jpeg","1025"),frame));
 const corrupt=Buffer.from(bytes);corrupt[100]=0;
 await assert.rejects(readVerifiedDirectFrame(make(corrupt),frame));
});
test("bounded prepare parser rejects malformed and oversized bodies without relying on declared length",async()=>{
 assert.deepEqual(await readBoundedDirectJson(new Request("https://example.test",{method:"POST",body:"{}"})),{});
 await assert.rejects(readBoundedDirectJson(new Request("https://example.test",{method:"POST",body:"{"})));
 await assert.rejects(readBoundedDirectJson(new Request("https://example.test",{method:"POST",body:"x".repeat(65537)})),/direct_manifest_too_large/);
});

test("production admission is explicitly enabled, exact authenticated Linux identity; pilot is unchanged",()=>{
 const prod={MONITORIA_EVENT_DIRECT_PRODUCTION_ENABLED:"1"};
 assert.equal(directAdmissionScope(auth,now,{}),null);
 assert.equal(directUploadEnabled({}),false);
 assert.equal(directUploadEnabled(prod),true);
 assert.deepEqual(directAdmissionScope(auth,now,prod),{organizationId:id(1),cameraId:id(2),agentId:id(3),mode:"production"});
 assert.equal(directAdmissionScope({...auth,agent:{...auth.agent,organizationId:id(99)}},now,prod),null);
 assert.equal(directAdmissionScope({...auth,agent:{...auth.agent,platform:"win32"}},now,prod),null);
 assert.equal(directAdmissionScope({...auth,agent:{...auth.agent,androidMode:"conventional"}},now,prod),null);
 assert.equal(directAdmissionScope(auth,now,{...prod,...env()})?.mode,"pilot");
});

test("5D.2 Windows requires two flags, proved install and approved release",()=>{
 const windows={...auth,agent:{...auth.agent,platform:"win32",version:"1.1.0",installationProved:true}};
 const prod={MONITORIA_EVENT_DIRECT_PRODUCTION_ENABLED:"1",MONITORIA_EVENT_DIRECT_WINDOWS_ENABLED:"1"};
 assert.equal(directAdmissionScope(windows,now,prod)?.mode,"production");
 for(const key of Object.keys(prod))assert.equal(directAdmissionScope(windows,now,{...prod,[key]:"0"}),null);
 for(const changed of [{version:"1.0.9"},{installationProved:false},{organizationId:id(90)},{androidMode:"conventional" as const}]){
  assert.equal(directAdmissionScope({...windows,agent:{...windows.agent,...changed}},now,prod),null);
 }
 assert.equal(directPilotScope(windows,true,now,env()),null);
});
