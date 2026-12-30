import {test} from "node:test";
import assert from "node:assert/strict";
import {normalizeOniiDailyRows,type OniiDailyScope} from "../src/pdv/onii-daily-snapshot";
import {oniiScreenCalendar,oniiScreenBaskets,oniiRolloverWindow,outsideRolloverContext} from "../src/pdv/onii-visit-screen";
import {screenAttempts,screenCues} from "../src/lib/visit-screen";
import type {OniiVisitFile} from "../src/pdv/onii-visit-file";
const headers=["Data / Hora (GMT -3)","ID Transação","Status","Loja","Item","Cód. de Barras","Qtd",
 "Preço Un.","Total Item","Total Carrinho","Total Pago","Crédito Pré-pago","Demais formas de pagto.",
 "Modalidade","Desconto (cashback)","Desconto (cupom)","Desconto Promoção","Formato Transação"];
const scope:OniiDailyScope={organizationId:"00000000-0000-4000-8000-000000000001",
 moduleId:"00000000-0000-4000-8000-000000000002",terminalId:"K",branchCode:"Q",headers,exportStore:"Artificial"};
const day="2026-12-29",adjacent="2026-12-30";
const selection={enabled:true as const,primaryDay:day,adjacentDay:adjacent};
const now=Date.parse("2026-12-31T03:00:01Z");
const make=(d:string,id:string,status="Sucesso",channel:"tef"|"ecommerce"|"unknown"="tef",s=scope,clock=d===day?"23:59:30":"00:00:30"):OniiVisitFile=>{
 const paid=status==="Sucesso";
 const snapshot=normalizeOniiDailyRows([headers,[d+" "+clock,id,status,s.exportStore,"artificial item","42","1","2","2","2",paid?"2":"0","0",paid?"2":"0","pix","0","0","0",channel]],s);
 return {snapshot,channels:new Map(snapshot.transactions.map(t=>[t.identity,channel]))};
};
const a=()=>make(day,"a".repeat(24),"Cancelada","ecommerce");
const b=()=>make(adjacent,"b".repeat(24),"Sucesso","tef");
test("the native replay sees an interrupted app attempt before midnight and paid basket after it, without merging their day totals",()=>{
 const c=oniiScreenCalendar([a(),b()],scope,selection,now);
 assert.deepEqual(c.summaries.map(x=>[x.localDate,x.attempts,x.paid,x.paidCents,x.commercialMilli]),[
 [day,1,0,"0","0"],[adjacent,1,1,"200","1000"]]);
 assert.equal(c.baskets[0].channel,"ecommerce");
 const match=screenAttempts(c.baskets,120000);
 assert.equal(match[0].candidate?.key,c.baskets[1].key);
 assert.equal(match[0].candidate?.delayMs,60000);
 assert.equal(c.baskets.filter(x=>x.state==="paid").length,1);
 assert.deepEqual(oniiScreenCalendar([b(),a()],scope,selection,now),c);
});
test("both days compete for one counter cue near midnight, even when one is app",()=>{
 const c=oniiScreenCalendar([make(day,"a".repeat(24),"Sucesso","ecommerce"),b()],scope,selection,now);
 const pivot=Date.parse("2026-12-30T03:00:00Z");
 const views=[{role:"checkout" as const,from:pivot-60000,to:pivot+60000,cues:[{kind:"counter" as const,at:pivot,shapes:1,edge:false,cleared:true}]}];
 const rows=screenCues(c.baskets,views,120000,120000);
 assert.equal(rows.length,2);
 assert.ok(rows.every(r=>r.counterAmbiguous&&r.counterCandidate===null));
});
test("cross-date identity and case aliases fail closed rather than deciding a newer transaction",()=>{
 for(const d of ["a","A"]){
  assert.throws(()=>oniiScreenCalendar([a(),make(adjacent,d.repeat(24))],scope,selection,now),/rollover_transaction_conflict/);
 }
 const altered=b();const change={...altered.snapshot,transactions:altered.snapshot.transactions.map(t=>({...t,identity:"onii:"+"0".repeat(64)}))};
 assert.throws(()=>oniiScreenCalendar([a(),{...altered,snapshot:change}],scope,selection,now),/rollover_transaction_conflict/);
});
test("missing, repeated, open, nonconsecutive or wrong-scope reports never enter cross-day screen",()=>{
 const other={...scope,branchCode:"OTHER"};
 const cases=[()=>oniiScreenCalendar([a()],scope,selection,now),
   ()=>oniiScreenCalendar([a(),a()],scope,selection,now),
   ()=>oniiScreenCalendar([a(),b()],scope,selection,Date.parse("2026-12-30T22:00:00Z")),
   ()=>oniiScreenCalendar([a(),b()],scope,{...selection,adjacentDay:"2027-01-01"},now),
   ()=>oniiScreenCalendar([a(),make(adjacent,"b".repeat(24),"Sucesso","tef",other)],scope,selection,now),
   ()=>oniiScreenCalendar([a(),{...b(),channels:new Map()}],scope,selection,now)];
 for(const f of cases)assert.throws(f);
});
test("single-day native basket projection stays independent; paired totals only describe reports, not visit coverage",()=>{
 const f=a();const c=oniiScreenCalendar([f,b()],scope,selection,now);
 assert.deepEqual(c.baskets.slice(0,1),oniiScreenBaskets(f));
 assert.equal(c.window.from,Date.parse("2026-12-29T03:00:00Z"));
 assert.equal(c.window.to,Date.parse("2026-12-31T03:00:00Z"));
 assert.ok(!("paid" in c)&&!("coverage" in c));
});

test("outer-edge holes are pending while the selected midnight has both fiscal context dates",()=>{
 const win=oniiRolloverWindow(selection,now),span=120000;
 assert.equal(outsideRolloverContext(win,win.from+span-1,span),true);
 assert.equal(outsideRolloverContext(win,win.to-span,span),true);
 assert.equal(outsideRolloverContext(win,Date.parse("2026-12-30T03:00:00Z"),span),false);
 assert.throws(()=>oniiRolloverWindow(selection,Date.parse("2026-12-30T11:15:00Z")),/invalid_rollover_days/);
 // Representative prior-day crossing into 29/12 is selectable at 08:15.
 assert.equal(oniiRolloverWindow({...selection,adjacentDay:"2026-12-28"},Date.parse("2026-12-30T11:15:00Z")).last,day);
});
