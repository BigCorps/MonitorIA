import test from "node:test";
import assert from "node:assert/strict";
import {refreshReports} from "../src/customer-service/reports";
const privacy={controller:"Loja Centro",contact:"privacidade@example.test",purpose:"Proteção das áreas comuns",areas:"Entrada",access:"Gestor",retention:"Nuvem conforme plano; local conforme configuração"};
function fixture(options:{start?:string|null;privacy?:boolean;failedCounts?:boolean;oldHealth?:boolean}={}){
 const writes:any[]=[],calls:any[]=[];let prior=false;
 const rows:any={cameras:[{id:"camera-1",name:"Entrada",pairing_status:"paired",last_seen_at:new Date().toISOString(),health_intelligence_enabled:true,health_status:"healthy",health_last_observed_at:options.oldHealth?"2020-01-01T00:00:00Z":new Date().toISOString(),health_observation_interval_seconds:300}],customer_service_installations:options.privacy===false?null:{privacy_details:privacy},capture_sessions:options.start===null?null:{started_at:options.start??new Date(Date.now()-8*86400000).toISOString()}};
 const db:any={from(table:string){let value=rows[table],kind:string|undefined;const filters:any={};const q:any={select(){return q},eq(k:string,v:any){filters[k]=v;if(k==="kind")kind=v;return q},gt(){return q},in(){return q},order(){return q},limit(){return q},maybeSingle:async()=>({data:table==="customer_service_reports"?(prior?{id:"existing"}:null):value,error:null}),async upsert(row:any){writes.push(row);if(row.kind==="first_week")prior=true;return {data:null,error:null}},then(resolve:any){return Promise.resolve({data:value,error:null}).then(resolve)}};calls.push({table,filters,getKind:()=>kind});return q;},async rpc(name:string,args:any){calls.push({name,args});return {data:[{id:"camera-1",name:"Entrada",events:3,sessions:2,healthIncidents:1}],error:options.failedCounts?Error("unavailable"):null};}};
 return {db,writes,calls};
}
test("activation requires actual received images and filled privacy details",async()=>{
 for(const options of [{start:null},{privacy:false}]){const f=fixture(options);await refreshReports(f.db,"org-a");assert.equal(f.writes.some(w=>w.kind==="activation"),false);}
 const f=fixture();await refreshReports(f.db,"org-a");const report=f.writes.find(w=>w.kind==="activation");assert.equal(report.organization_id,"org-a");assert.equal(report.payload.privacy.controller,"Loja Centro");assert.equal(report.payload.cameras[0].name,"Entrada");
});
test("week starts from session with received frames, not signup, and waits seven days",async()=>{
 const f=fixture({start:new Date(Date.now()-6*86400000).toISOString()});await refreshReports(f.db,"org-a");assert.equal(f.writes.some(w=>w.kind==="first_week"),false);
 const ready=fixture();await refreshReports(ready.db,"org-a");const report=ready.writes.find(w=>w.kind==="first_week");assert.ok(report);assert.equal(Date.parse(report.period_end)-Date.parse(report.period_start),7*86400000);assert.equal(report.payload.cameras[0].events,3);
});
test("a failed count never turns into zero or a completed weekly report",async()=>{
 const f=fixture({failedCounts:true});await assert.rejects(()=>refreshReports(f.db,"org-a"),/customer_report_unavailable/);assert.equal(f.writes.some(w=>w.kind==="first_week"),false);
});
test("stale health checks cannot be presented as currently healthy",async()=>{
 const f=fixture({oldHealth:true});await refreshReports(f.db,"org-a");assert.equal(f.writes.find(w=>w.kind==="activation").payload.cameras[0].healthStatus,"offline");
});
