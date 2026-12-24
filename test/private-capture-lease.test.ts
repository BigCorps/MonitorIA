import assert from "node:assert/strict";
import test from "node:test";
import {buildPrivateCaptureLease,privateCaptureLeaseOptIn,PRIVATE_CAPTURE_MAX_MS,type CaptureLeaseScope} from "../src/lib/private-capture-lease";
const scope:CaptureLeaseScope={purpose:"onii",organizationId:"11111111-1111-4111-8111-111111111111",
 agentId:"22222222-2222-4222-8222-222222222222",cameraId:"33333333-3333-4333-8333-333333333333",
 bindingId:"44444444-4444-4444-8444-444444444444",revision:"a".repeat(64)};
const now=Date.parse("2026-12-24T16:00:00Z");
const iso=(n:number)=>new Date(n).toISOString();
const key=[scope.purpose,scope.organizationId,scope.agentId,scope.cameraId].join("/");
test("private capture is opt-in for exact purpose/organization/agent/camera",()=>{
 assert.equal(privateCaptureLeaseOptIn(scope,true,undefined),false);
 assert.equal(privateCaptureLeaseOptIn(scope,false,key),false);
 assert.equal(privateCaptureLeaseOptIn(scope,true,key),true);
 for(const changed of [{...scope,purpose:"ordinary" as const},{...scope,cameraId:scope.agentId},{...scope,organizationId:scope.agentId},{...scope,agentId:scope.cameraId}]){
  assert.equal(privateCaptureLeaseOptIn(changed,true,key),false);
 }
});
test("maximum 2 hours, never beyond live entitlement",()=>{
 const lease=buildPrivateCaptureLease(scope,iso(now-1000),iso(now+PRIVATE_CAPTURE_MAX_MS*10),now);
 assert.equal(lease?.capability,"private_capture_only");assert.equal(lease?.issuedAtMs,now);assert.equal(lease?.expiresAtMs,now+7200000);
 assert.deepEqual(lease?.scope,scope);
 const short=buildPrivateCaptureLease(scope,iso(now-1000),iso(now+12000),now);
 assert.equal(short?.expiresAtMs,now+12000);
});
test("malformed, future, expired and unknown grants cannot issue any local authorization",()=>{
 for(const [start,end] of [[iso(now+1),iso(now+10000)],[iso(now-1),iso(now)],["unknown",iso(now+1000)],[iso(now-1),""]]){
  assert.equal(buildPrivateCaptureLease(scope,start,end,now),null);
 }
 assert.equal(buildPrivateCaptureLease({...scope,revision:"bad"},iso(now-1),iso(now+1000),now),null);
});
