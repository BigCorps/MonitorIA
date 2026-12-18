import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import ts from "typescript";
import {estimatedOperationalCost,nonnegativeNumber,storageMonthProjection,reconcileVercelFocus} from "../src/lib/operational-cost-values";

const orgA="00000000-0000-4000-8000-000000000001",orgB="00000000-0000-4000-8000-000000000002";
const project="prj_5YEoHm2nwgMhcQZooDGSYm4okdvk";

test("missing telemetry is not zero; storage is a decimal GB-month projection and not included as a second expense",()=>{
  for(const value of [undefined,null,"",false,"not available",NaN,Infinity,-2,{},[]]) assert.equal(nonnegativeNumber(value),null);
  assert.equal(nonnegativeNumber("0"),0);
  assert.equal(nonnegativeNumber("1.25"),1.25);
  assert.equal(storageMonthProjection(5e9,.02),.1);
  assert.equal(storageMonthProjection(5e9,null),null);
  assert.equal(storageMonthProjection(null,.02),null);
  assert.equal(estimatedOperationalCost(1,[0,2,null]),null);
  assert.equal(estimatedOperationalCost(null,[1,2,3]),null);
  assert.equal(estimatedOperationalCost(1,[0,2,3,0,0,0]),6);
});
const row=(service:string,amount:number,id?:string,unit="gigabyte",quantity:unknown=2)=>({
  ServiceName:service,BillingCurrency:"USD",BilledCost:amount,EffectiveCost:999,
  ChargePeriodStart:"2026-12-16T08:00:00Z",ChargePeriodEnd:"2026-12-17T08:00:00Z",
  Tags:id?{ProjectId:id}:null,ConsumedQuantity:quantity,ConsumedUnit:unit,
});
test("FOCUS sums only billed amounts scoped to MonitorIA, separates shared charges and units, handles credits",()=>{
  const rows=[row("Fast Origin Transfer",4,project),row("Fast Origin Transfer",-1,project),
    row("Build CPU Minutes",2,project,"minute",5),row("Build CPU Minutes",1,project,"second",30),
    row("Build CPU Minutes",0,project,"minute",null),row("Pro",3),row("Fast Origin Transfer",100,"other")];
  const report=reconcileVercelFocus(rows.map(r=>JSON.stringify(r)).join("\n"));
  assert.equal(report.projectBilledUsd,6);
  assert.equal(report.unassignedBilledUsd,3);
  assert.equal(report.otherProjectRecords,1);
  assert.equal(report.projectRecords,5);
  const build=report.groups.find(g=>g.service==="Build CPU Minutes")!;
  assert.equal(build.billedUsd,3);
  assert.deepEqual(build.quantities,[{unit:"minute",value:5,records:1},{unit:"second",value:30,records:1}]);
  assert.deepEqual(reconcileVercelFocus(JSON.stringify(rows)),report);
});
test("partial connector envelopes, wrong currency, invalid periods and missing project are rejected",()=>{
  assert.throws(()=>reconcileVercelFocus(JSON.stringify({summary:{},sample:[row("test",1,project)]})),/registros?|necessários/i);
  assert.throws(()=>reconcileVercelFocus(JSON.stringify([row("test",1,"other")])),/Nenhum registro/);
  assert.throws(()=>reconcileVercelFocus(JSON.stringify([{...row("test",1,project),BillingCurrency:"BRL"}])),/USD/);
  assert.throws(()=>reconcileVercelFocus(JSON.stringify([{...row("test",1,project),ChargePeriodEnd:"bad"}])),/período/);
  assert.throws(()=>reconcileVercelFocus(JSON.stringify([{...row("test",1,project),BilledCost:null}])),/valores/);
});

type Call={table:string;ops:[string,...unknown[]][]};
function loader(resolve:(call:Call)=>{data:any;error:unknown}){
  const calls:Call[]=[];
  const exports:Record<string,any>={};
  const js=ts.transpileModule(readFileSync("src/lib/operational-cost-data.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  runInNewContext(js,{exports,Date,require:(name:string)=>{
    if(name==="server-only")return {};
    if(name.endsWith("operational-cost-values")) return {nonnegativeNumber};
    if(name.endsWith("/supabase/admin"))return {createAdminClient:()=>({from(table:string){
      const call:Call={table,ops:[]};calls.push(call);
      const builder:any={then:(ok:(value:unknown)=>unknown)=>Promise.resolve(resolve(call)).then(ok)};
      for(const method of ["select","eq","order","limit","range","maybeSingle","in"])
        builder[method]=(...args:unknown[])=>{call.ops.push([method,...args]);return builder;};
      return builder;
    }})};
    throw Error(name);
  }});
  return {exports,calls};
}
test("admin query loads options only until a valid org is selected; selected org ranges and camera IDs are bounded",async()=>{
  const {exports,calls}=loader(call=>{
    if(call.table==="organizations")return {data:[{id:orgA,name:"A"},{id:orgB,name:"B"}],error:null};
    assert.ok(call.ops.some(x=>x[0]==="eq"&&x[1]==="organization_id"&&x[2]===orgA));
    if(call.table==="organization_usage_monthly") return {data:{estimated_ai_cost_usd:"1.25",production_ai_cost_usd:1,experimental_ai_cost_usd:.25,events_count:3},error:null};
    if(call.table==="camera_retention_usage")return {data:Array.from({length:51},(_,i)=>({camera_id:"c"+i,camera_name:"Camera",total_bytes:i===0?0:1e9})),error:null};
    if(call.table==="camera_usage_monthly")return {data:[{camera_id:"c0",estimated_ai_cost_usd:0}],error:null};
    throw Error(call.table);
  });
  const invalid=exports.normalizeOperationalCostQuery({organization:"bad",month:"2026-99",page:"-1"},new Date("2026-12-18"));
  assert.equal(invalid.organization,"");assert.equal(invalid.month,"2026-12");assert.equal(invalid.page,1);
  assert.equal((await exports.loadOperationalCostData(invalid)).detail,null);
  assert.equal(calls.length,1);
  calls.length=0;
  const scoped=exports.normalizeOperationalCostQuery({organization:orgA,month:"2026-12",page:"2"},new Date("2026-12-18"));
  const {detail}=await exports.loadOperationalCostData(scoped);
  assert.equal(detail.cameras.length,50);
  assert.equal(detail.hasNext,true);
  assert.equal(detail.summary.estimatedAiUsd,1.25);
  assert.equal(detail.cameras[0].estimatedAiUsd,0);
  assert.equal(detail.cameras[1].estimatedAiUsd,null);
  assert.equal(detail.cameras[0].storageBytes,0);
  assert.equal(detail.cameras[1].storageBytes,1e9);
  assert.equal(calls.length,4);
  assert.ok(calls.find(c=>c.table==="camera_retention_usage")?.ops.some(x=>x[0]==="range"&&x[1]===50&&x[2]===100));
  assert.ok(calls.find(c=>c.table==="camera_usage_monthly")?.ops.some(x=>x[0]==="in"&&Array.isArray(x[2])&&x[2].length===50));
});
test("admin authorization precedes privileged load and import is local with no provider secrets, API or database writes",()=>{
  const page=readFileSync("app/dashboard/admin/ai/operational-costs/page.tsx","utf8");
  const review=readFileSync("app/dashboard/admin/ai/operational-costs/cost-review.tsx","utf8");
  const data=readFileSync("src/lib/operational-cost-data.ts","utf8");
  assert.ok(page.indexOf("await requireInternalOperator()")<page.indexOf("await loadOperationalCostData(input)"));
  assert.match(data,/import "server-only"/);
  assert.doesNotMatch(data,/\.(insert|update|delete|upsert)\(/);
  assert.match(review,/await file.text\(\)/);
  assert.doesNotMatch(review,/fetch\(|localStorage|createAdminClient/);
  assert.match(page,/Não integrado/);
});
