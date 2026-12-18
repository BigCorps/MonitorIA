import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function read(path: string) { return readFileSync(path, "utf8"); }
type Call = { table: string; operations: [string, ...unknown[]][] };
type Result = { data: any; count?: number; error: unknown };
function fixture(resolve: (call: Call) => Result) {
  const calls: Call[] = [];
  const exports: Record<string, any> = {};
  const code = ts.transpileModule(read("src/lib/dashboard-data.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(code, { exports, console, process, require: (name: string) => {
    if (!name.endsWith("/supabase/server")) throw Error(name);
    return { createClient: async () => ({ from(table: string) {
      const call: Call = { table, operations: [] };
      calls.push(call);
      const builder: any = { then: (ok: (result: Result) => unknown) => Promise.resolve(resolve(call)).then(ok) };
      for (const method of ["select", "eq", "is", "in", "gte", "order", "limit", "maybeSingle"]) {
        builder[method] = (...args: unknown[]) => { call.operations.push([method, ...args]); return builder; };
      }
      return builder;
    } }) };
  }});
  return { data: exports, calls };
}
const has = (call: Call, op: string, field: string, value: unknown) =>
  call.operations.some(x => x[0] === op && x[1] === field && x[2] === value);
const org = { id: "org-a", name: "A", slug: "a", planCode: "basic", role: "owner" };
const site = { id: "site-a", name: "A", timezone: "America/Sao_Paulo" };

test("overview reads four necessary queries, retains readiness and local-day event count, loads only displayed six", async () => {
  const {data, calls} = fixture(call => {
    if (call.table === "cameras") return {data: null, count: 4, error: null};
    if (call.table === "retention_policies") return {data: {metadata_days: 7}, error: null};
    if (call.table === "events") {
      if (call.operations.some(x => x[0] === "limit")) return {data: [{id:"event", started_at:"2026-12-18T12:00:00Z", headline:null, summary:"Movimento", primary_event_type:"other", corrected_event_type:"person", confidence:.88, requires_review:true}], error:null};
      return {data:null, count:42,error:null};
    }
    throw Error("Unexpected read: "+call.table);
  });
  const result = await data.getDashboardData(org,site);
  assert.equal(calls.length,4);
  assert.equal(result.eventsToday,42);
  assert.equal(result.databaseReady,true);
  assert.equal(result.retention.metadata_days,7);
  assert.equal(result.recentEvents[0].headline,"Movimento");
  assert.equal(result.recentEvents[0].type,"person");
  for (const c of calls) assert.ok(has(c,"eq","organization_id",org.id));
  for(const c of calls.filter(c=>c.table==="events")){
    assert.ok(has(c,"eq","site_id",site.id));
    assert.ok(has(c,"is","deleted_at",null));
  }
  assert.ok(calls.some(c=>c.table==="events"&&c.operations.some(o=>o[0]==="limit"&&o[1]===6)));
  assert.ok(calls.some(c=>c.table==="events"&&c.operations.some(o=>o[0]==="gte"&&o[1]==="started_at")));
});

test("camera filtering uses existing narrow projection; camera detail scopes query before retrieving thumbnails", async () => {
  const {data,calls}=fixture(call=>{
    assert.ok(has(call,"eq","organization_id",org.id));
    if(call.table==="cameras")return {data:[{id:"c1",site_id:site.id,site:{name:"Unidade"},name:"Caixa",status:"online",source_kind:"live_camera",pairing_status:"paired"}],error:null};
    if(call.table==="camera_profiles")return {data:[],error:null};
    if(call.table==="storage_assets")return {data:[],error:null};
    throw Error("unexpected table");
  });
  const selection=await data.getOrganizationSetupCameras(org.id);
  assert.equal(calls.length,1);
  assert.equal(selection[0].name,"Caixa");
  assert.equal(selection[0].sourceKind,"live_camera");
  assert.equal(selection[0].siteId,site.id);
  assert.equal(selection[0].pairingStatus,"paired");
  assert.ok(!("monitoringSchedule" in selection[0]));
  calls.length=0;
  const camera=await data.getOrganizationCamera(org.id,"c1");
  assert.equal(camera.id,"c1");
  assert.ok(has(calls[0],"eq","id","c1"));
  for(const c of calls.slice(1)) assert.ok(c.operations.some(x=>x[0]==="in"&&x[1]==="camera_id"&&String(x[2])==="c1"));
});
test("timeline, sale detail, event detail and search do not load full camera profiles for selectors",()=>{
  for(const path of ["app/dashboard/events/page.tsx","app/dashboard/events/[eventId]/page.tsx","app/dashboard/events/pdv-sale/page.tsx","app/dashboard/search/page.tsx"]){
    const source=read(path);
    assert.match(source,/getOrganizationSetupCameras/);
    assert.doesNotMatch(source,/getOrganizationCameras/);
  }
  assert.match(read("app/dashboard/events/page.tsx"),/\.map\(\(\{id,name,sourceKind\}\)=>\(\{id,name,sourceKind\}\)\)/);
  assert.match(read("app/dashboard/events/pdv-sale/page.tsx"),/window\?\(localKey\?localCameras:/);
});
test("shared source facts use React render-only caching, and image/video access stays lazy and scoped",()=>{
  assert.match(read("src/lib/source-context.ts"),/export const getDashboardSourceContext = cache\(getOrganizationSourceContext\)/);
  for(const path of ["app/dashboard/layout.tsx","app/dashboard/page.tsx"]) assert.match(read(path),/getDashboardSourceContext\(/);
  assert.match(read("app/dashboard/events/event-thumbnail.tsx"),/loading="lazy"/);
  assert.match(read("app/dashboard/events/pdv-sale/sale-media.tsx"),/tab==="clip"&&videos.length/);
  assert.match(read("app/dashboard/events/[eventId]/event-media.tsx"),/tab === "clip" && clip/);
});
