import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { MAX_FLOOR_PASSES, FLOOR_BUDGET_MS, refreshEvidenceFloors } from "../src/retention/refresh-floors";

const done = { assets: 0, clips: 0, events: 0, backlog: false };
const full = { ...done, assets: 128, backlog: true };
const wrap = (data:unknown) => ({ data, error:null });

test("completes only after a confirmed partial or empty final batch", async () => {
  const rows = [full, full, { ...done, events: 1 }];
  assert.deepEqual(await refreshEvidenceFloors(async () => wrap(rows.shift())), {status:"complete", passes:3});
  assert.deepEqual(await refreshEvidenceFloors(async () => wrap(done)), {status:"complete", passes:1});
});

test("a failed or ambiguous pass blocks both sweeps even after prior progress", async () => {
  for (const data of [null, undefined, [], {}, {backlog:false}, {...done,events:-1},
    {...done, clips:0.5}, {...done,assets:"0"}, {...done,backlog:"false"}]) {
    assert.equal((await refreshEvidenceFloors(async () => wrap(data))).status,"invalid_result");
  }
  assert.equal((await refreshEvidenceFloors(async () => ({data:done,error:{}}))).status,"rpc_error");
  let left=1;
  assert.deepEqual(await refreshEvidenceFloors(async () => {
    if (left-- > 0) return wrap(full);
    throw new Error("timeout");
  }), { status:"rpc_error",passes:2 });
});

test("a stuck backlog and both budgets fail closed", async () => {
  assert.deepEqual(await refreshEvidenceFloors(async () => wrap({...done,backlog:true})), {status:"no_progress",passes:1});
  assert.deepEqual(await refreshEvidenceFloors(async () => wrap(full),() => 0), {status:"budget",passes:MAX_FLOOR_PASSES});
  let now=0;
  assert.deepEqual(await refreshEvidenceFloors(async () => {
    now+=FLOOR_BUDGET_MS;
    return wrap(full);
  },() => now),{status:"budget",passes:1});
});

test("regular asset, metadata and PDV deletion remain behind the floor check", () => {
  const route=readFileSync(new URL("../app/api/cron/retention/route.ts",import.meta.url),"utf8");
  assert.match(route,/floorUnavailable\s*=\s*floor\.status\s*!==\s*"complete"/);
  for (const name of ["STORAGE","METADATA"])
    assert.ok(route.includes("!floorUnavailable && batch < MAX_"+name+"_BATCHES"));
  assert.match(route,/pdvSaleClipRetention=floorUnavailable\?[^;]+:await cleanupPdvSaleClips/);
});
