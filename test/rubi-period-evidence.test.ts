import test from "node:test";
import assert from "node:assert/strict";
import {periodReportContext,periodStationWindows} from "../src/pdv-legal/rubi-period-evidence";
import {periodCategoryTitles} from "../src/pdv-legal/rubi-daily-review";

const at=(time:string)=>"2026-12-31T"+time+"-03:00";
const day={from:at("00:00:00"),to:"2027-01-01T00:00:00-03:00"};
const session={id:"a",startedAt:at("15:00:00"),endedAt:at("15:02:00"),chapters:[{eventId:"e"}]};
const rows=[{id:"a",started_at:session.startedAt,ended_at:session.endedAt,status:"completed",chapter_count:1}];
const cashier={id:"1",at:at("15:00:30"),channel:"tef",status:"Cancelada"};
const app={id:"2",at:at("15:01:00"),channel:"ecommerce",status:"Sucesso"};

test("detail exposes ordered contextual channels even for multiple attempts, without IDs or assignment",()=>{
 const facts=[app,{...cashier,id:"3",at:at("14:59:59")},cashier];
 assert.deepEqual(periodReportContext(session,rows,facts,true,day),[
  {atMs:Date.parse(cashier.at),status:"Transação cancelada",channel:"Caixa"},
  {atMs:Date.parse(app.at),status:"Venda registrada",channel:"Aplicativo"},
 ]);
 assert.match(periodCategoryTitles.unmatched,/caixa/);
});
test("missing or changed scope, duplicate facts and incomplete read disclose no context",()=>{
 for(const detail of [undefined,{...session,id:"b"},{...session,endedAt:at("15:02:01")}])
  assert.equal(periodReportContext(detail,rows,[app],true,day),null);
 assert.equal(periodReportContext(session,rows,[app,app],true,day),null);
 assert.equal(periodReportContext(session,rows,[app],false,day),null);
 assert.equal(periodReportContext(session,rows,[app],true,{...day,to:session.endedAt}),null);
});
test("display links only authorized chapters and keeps product uncertainty separate from door times",()=>{
 const t=Date.parse(session.startedAt);
 const base={eventId:"e",startedAt:session.startedAt,endedAt:session.endedAt,sampleCount:10,usableSamples:5,
  stationWindow:{fromMs:t+20000,toMs:t+24001},doorWindows:[{fromMs:t+1,toMs:t+2001}]};
 assert.deepEqual(periodStationWindows(session,[{...base,eventId:"outside"},base,base]),[
  {eventId:"e",kind:"door",fromMs:t+1,lastMs:t+2000},
  {eventId:"e",kind:"merchandise",fromMs:t+20000,lastMs:t+24000},
 ]);
 assert.deepEqual(periodStationWindows(session,[{...base,startedAt:at("14:59:59")}]),[]);
 assert.deepEqual(periodStationWindows(session,[{...base,stationWindow:undefined,doorWindows:[{fromMs:t-1,toMs:t+4000}]}]),[]);
});
