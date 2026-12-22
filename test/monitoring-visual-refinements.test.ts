import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {activityPeriod,orderedActivitySites,activityBucketIndex,fixedDailySalesModules} from "../src/daily-reports/rolling-period";

test("day is default; monthly view is scoped to connected integrations",()=>{
 assert.equal(activityPeriod("",true),"day");
 assert.equal(activityPeriod("month",true),"month");
 assert.equal(activityPeriod("month",false),"day");
 assert.equal(activityPeriod("invalid",true),"day");
});
test("paired locations precede unconnected locations without client-specific names",()=>{
 const sites=[{id:"a"},{id:"b"},{id:"c"},{id:"d"},{id:"e"}];
 const cameras=[{siteId:"a",pairingStatus:"paired",sourceKind:"live_camera"},{siteId:"d",pairingStatus:"paired",sourceKind:"live_camera"},{siteId:"b",pairingStatus:"paired",sourceKind:"local_recording"}];
 assert.deepEqual(orderedActivitySites(sites,cameras).map(s=>s.id),["a","d","b","c","e"]);
 assert.deepEqual(sites.map(s=>s.id),["a","b","c","d","e"]);
});
test("local date buckets accept variable day lengths and exclude future records",()=>{
 const starts=[0,86400000,86400000+23*3600000,2*86400000+24*3600000];
 assert.equal(activityBucketIndex(starts,starts[3]!+500,starts[1]!),1);
 assert.equal(activityBucketIndex(starts,starts[3]!+500,starts[2]!-1),1);
 assert.equal(activityBucketIndex(starts,starts[3]!+500,-1),-1);
 assert.equal(activityBucketIndex(starts,starts[3]!+500,starts[3]!+500),-1);
});
test("fiscal item panel stays immediately below media and before interpretation",()=>{
 const page=readFileSync("app/dashboard/events/pdv-sale/page.tsx","utf8");
 const media=page.indexOf('aria-label="Registros visuais da venda"'),items=page.indexOf('aria-label="Itens do cupom"'),analysis=page.indexOf('aria-label="Interpretação da IA"');
 assert.ok(media>=0&&media<items&&items<analysis);
 assert.equal(page.match(/aria-label="Itens do cupom"/g)?.length,1);
 assert.match(page,/SaleStatusIndicator state=\{presentation.state\}/);
});
test("only terminal comparisons render thumbs; mobile uses three columns with even-site fallback",()=>{
 const icon=readFileSync("app/dashboard/events/sale-status-indicator.tsx","utf8");
 assert.match(icon,/state==="compatible"\|\|state==="difference"/);
 const css=readFileSync("app/dashboard/events/events.module.css","utf8");
 assert.match(css,/\.unitFilters\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
 assert.match(css,/data-even-sites="true".*data-all-sites="true"\]\{grid-column:1\/-1\}/);
 const page=readFileSync("app/dashboard/events/page.tsx","utf8");
 assert.match(page,/activity_period:"month",range:"custom",from:h.date,to:h.date/);
 assert.match(page,/period=activityPeriod\(scalar\(rawParams.activity_period\),integratedLayout\)/);
});

test("daily file sales anchor only the selected sales day; mixed, live, events and all remain rolling",()=>{
 const daily=[{moduleId:"daily-a",dailyFile:true},{moduleId:"daily-a",dailyFile:true},{moduleId:"daily-b",dailyFile:true}];
 assert.deepEqual(fixedDailySalesModules(daily,"sales","day",true),["daily-a","daily-b"]);
 for(const mode of ["events","all"] as const)assert.equal(fixedDailySalesModules(daily,mode,"day",true),null);
 assert.equal(fixedDailySalesModules(daily,"sales","month",true),null);
 assert.equal(fixedDailySalesModules(daily,"sales","day",false),null);
 assert.equal(fixedDailySalesModules([...daily,{moduleId:"live",dailyFile:false}],"sales","day",true),null);
 assert.equal(fixedDailySalesModules([],"sales","day",true),null);
});
