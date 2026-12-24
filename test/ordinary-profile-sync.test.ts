import test from "node:test";
import assert from "node:assert/strict";
import { OrdinaryProfileSync } from "../agent/src/ordinary-profile-sync";
import type { RemoteCamera } from "../agent/src/types";

const id="22222222-2222-4222-8222-222222222222";
const org="11111111-1111-4111-8111-111111111111";
const pid="33333333-3333-4333-8333-333333333333";
const agent="44444444-4444-4444-8444-444444444444";
const camera = {id, activeProfileId:pid, activeProfileVersion:2, monitoringAllowed:true, monitoringEnabled:true} as RemoteCamera;
const profile={cameraId:id,organizationId:org,profileId:pid,version:2,zones:[]};
const revision="a".repeat(64);

test("agent exports no credentials, reuses unchanged revision, drops revoked cameras", async () => {
  let value: string | null = null;
  let calls: (string | undefined)[] = [];
  let sync = new OrdinaryProfileSync(async (_base,_token,_camera,known) => {
    calls.push(known);
    return known ? {ok:true,unchanged:true,revision} : {ok:true,unchanged:false,revision,profile};
  }, {write:async v=>{value=v;},remove:async()=>{value=null;}});
  sync.refresh("https://monitoria.cam","private-test-token",agent,[camera],()=>true);
  await sync.settled();
  assert.ok(value);
  assert.ok(!String(value).includes("private-test-token"));
  assert.equal(JSON.parse(String(value)).cameras[id].profile.version,2);
  sync.refresh("https://monitoria.cam","private-test-token",agent,[camera],()=>true);
  await sync.settled();
  assert.deepEqual(calls,[undefined,revision]);
  sync.refresh("https://monitoria.cam","private-test-token",agent,[{...camera,monitoringAllowed:false}],()=>true);
  await sync.settled();
  assert.deepEqual(JSON.parse(String(value)).cameras,{});
  sync.clear();
  await sync.settled();
  assert.equal(value,null);
});

test("failure or mismatch cannot refresh an existing profile", async () => {
  let value = "";
  let phase=0;
  const sync = new OrdinaryProfileSync(async () => {
    if (phase===1) throw Error("revoked");
    return {ok:true,unchanged:false,revision,profile:{...profile,version:phase===2?3:2}};
  }, {write:async v=>{value=v;},remove:async()=>{value="";}});
  for (phase=0; phase<3; phase++) {
    sync.refresh("https://monitoria.cam","private-test-token",agent,[camera],()=>true);
    await sync.settled();
    assert.equal(Object.keys(JSON.parse(value).cameras).length,phase===0?1:0);
  }
});

test("a new profile scope supersedes an in-flight refresh", async () => {
  const writes: string[] = [];
  let version = 2;
  let finishOld!: () => void;
  let startOld!: () => void;
  const started = new Promise<void>(resolve => { startOld = resolve; });
  const wait = new Promise<void>(resolve => { finishOld = resolve; });
  const sync = new OrdinaryProfileSync(async (_base, _token, _camera, known) => {
    const fetchedVersion = version;
    if (known) {
      startOld();
      await wait;
    }
    return { ok: true, unchanged: false, revision, profile: { ...profile, version: fetchedVersion } };
  }, { write: async value => { writes.push(value); }, remove: async () => {} });

  const refresh = (activeProfileVersion: number) =>
    sync.refresh("https://monitoria.cam", "private-test-token", agent, [{ ...camera, activeProfileVersion }], () => true);
  refresh(2);
  await sync.settled();
  refresh(2);
  await started;
  version = 3;
  refresh(3);
  finishOld();
  await sync.settled();

  assert.deepEqual(writes.map(value => JSON.parse(value).cameras[id].profile.version), [2, 3]);
});

import {ApiError} from "../agent/src/api";
import {captureFailure, configuredCaptureRelay, type RelayOutcome} from "../agent/src/ordinary-capture-relay";

function relayFixture() {
  const events:RelayOutcome[]=[];
  let closes=0;
  const relay={cameraId:id,send:async(e:RelayOutcome)=>{events.push(e);},close:()=>{closes++;}};
  function grant() {
    const now=Date.now();
    return {schemaVersion:1,capability:"private_capture_only",scope:{purpose:"ordinary",organizationId:org,agentId:agent,cameraId:id,bindingId:pid,revision},
      issuedAtMs:now,expiresAtMs:now+7_200_000,captureFromMs:now-100_000,captureUntilMs:now+8_000_000};
  }
  return {relay,events,grant,closes:()=>closes};
}

test("configured target requests capture lease using the existing poll only; no grant persisted",async()=>{
  const f=relayFixture(), calls:unknown[]=[], writes:string[]=[];
  let mode="online";
  const sync=new OrdinaryProfileSync(async (_base,_token,_camera,known,lease)=>{
    calls.push([known,lease]);
    if(mode==="offline")throw new ApiError("unavailable",503,"profile_unavailable");
    return {ok:true,unchanged:false,revision,profile,privateCaptureLease:f.grant()};
  },{write:async v=>{writes.push(v);},remove:async()=>{}},f.relay);
  const refresh=()=>sync.refresh("https://monitoria.cam","private-token",agent,[camera],()=>true);
  refresh();await sync.settled();
  assert.equal(f.events[0]?.outcome,"online");
  mode="offline";refresh();await sync.settled();
  assert.deepEqual(calls,[[undefined,true],[revision,true]]);
  assert.equal(f.events[1]?.outcome,"failure");
  assert.ok(writes.every(v=>!v.includes("privateCaptureLease")&&!v.includes("private-token")));
  assert.deepEqual(JSON.parse(writes[1]!).cameras,{});
});

test("config failure reports from existing request and fences stale profile success",async()=>{
  const f=relayFixture();let count=0,finish!:()=>void,started!:()=>void;
  const waiting=new Promise<void>(r=>finish=r),begun=new Promise<void>(r=>started=r);
  const sync=new OrdinaryProfileSync(async()=>{
    if(++count===2){started();await waiting;}
    return {ok:true,unchanged:false,revision,profile,privateCaptureLease:f.grant()};
  },{write:async()=>{},remove:async()=>{}},f.relay);
  const refresh=()=>sync.refresh("https://monitoria.cam","token",agent,[camera],()=>true);
  refresh();await sync.settled();refresh();await begun;
  sync.configurationFailed(new ApiError("unavailable",503,null),()=>true);
  finish();await sync.settled();
  assert.deepEqual(f.events.map(e=>e.outcome),["online","failure"]);
  assert.equal(count,2);
  sync.configurationFailed(new ApiError("denied",401,null),()=>true);
  await sync.settled();
  const events=f.events.length;
  assert.ok(f.closes()>0);
  sync.configurationFailed(new ApiError("unavailable",503,null),()=>true);
  await sync.settled();
  assert.equal(f.events.length,events);
});

test("invalid or missing grant, scope change, and TLS error cannot preserve permission",async()=>{
  const f=relayFixture();let mode="ok";
  const sync=new OrdinaryProfileSync(async()=>{
    if(mode==="tls")throw Object.assign(new Error("certificate"),{cause:{code:"CERT_HAS_EXPIRED"}});
    const grant=f.grant();
    if(mode==="bad")grant.scope.organizationId=agent;
    return {ok:true,unchanged:false,revision,profile,privateCaptureLease:grant};
  },{write:async()=>{},remove:async()=>{}},f.relay);
  const refresh=()=>sync.refresh("https://monitoria.cam","token",agent,[camera],()=>true);
  refresh();await sync.settled();
  mode="bad";refresh();await sync.settled();
  assert.equal(f.events.length,1);assert.ok(f.closes()>0);
  mode="ok";refresh();await sync.settled();
  mode="tls";refresh();await sync.settled();
  assert.equal(f.events.length,2);
  assert.equal(captureFailure(new ApiError("rate",429,null)),429);
  assert.equal(captureFailure(Object.assign(new Error("TLS"),{cause:{code:"CERT_HAS_EXPIRED"}})),"unknown");
  assert.equal(configuredCaptureRelay({MONITORIA_PRIVATE_CAPTURE_RELAY:"1",MONITORIA_PRIVATE_CAPTURE_RELAY_CAMERA_ID:id,MONITORIA_PRIVATE_CAPTURE_RELAY_SOCKET:"/tmp/other.sock"},"linux"),undefined);
  assert.equal(configuredCaptureRelay({},"linux"),undefined);
});
