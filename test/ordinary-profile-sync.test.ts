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
