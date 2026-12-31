import test from "node:test";
import assert from "node:assert/strict";
import {dailyCandidates,dailyFactCounts,peopleByHour,periodCategory,type DailySaleReference} from "../src/pdv-legal/rubi-daily-review.ts";
const at=(s:string)=>"2026-12-30T"+s+"-03:00";
const w=(id:string,start:string,end:string)=>({id,started_at:at(start),ended_at:at(end),status:"closed_by_inactivity",chapter_count:1});
const f=(id:string,time:string,status:string,channel:string)=>({id,at:at(time),status,channel});
test("only time overlap from the physical point of sale provides a review candidate, never proof of purchase",()=>{
 const windows=[w("a","12:00:00","12:02:00"),w("b","14:00:00","14:02:00"),w("c","15:00:00","15:02:00")];
 const facts=[f("1","12:01:00","Sucesso","tef"),f("2","14:01:00","Cancelada","tef"),f("3","15:01:00","Sucesso","ecommerce")];
 const r=dailyCandidates(windows,facts,true);
 assert.deepEqual([...r.values()], [{kind:"sale",count:1,factId:"1"},{kind:"cancelled",count:1,factId:"2"},{kind:"unmatched",count:0}]);
 assert.deepEqual(dailyFactCounts(facts),{sales:2,cancelled:1,pending:0,app:1});
});
test("overlapping observations, two facts in one window, incomplete read and unknown status stay ambiguous",()=>{
 const windows=[w("a","12:00:00","12:02:00"),w("b","12:01:00","12:03:00"),w("c","15:00:00","15:02:00")];
 const facts=[f("1","12:01:30","Sucesso","tef"),f("2","15:01:00","Pendente","tef"),f("3","15:01:01","Sucesso","tef")];
 assert.deepEqual([...dailyCandidates(windows,facts,true).values()].map(x=>x.kind),["ambiguous","ambiguous","ambiguous"]);
 assert.equal(dailyCandidates([windows[0]],[],false).get("a")?.kind,"ambiguous");
 assert.equal(dailyCandidates([windows[0]], [f("3","12:01:00","unknown","tef")],true).get("a")?.kind,"ambiguous");
});

test("people chart counts estimates instead of sessions; unknowns are not counted as zero",()=>{
 const rows=[{...w("a","12:00:00","12:02:00"),probable_people_count:3},{...w("b","12:04:00","12:05:00"),probable_people_count:2},w("c","12:07:00","12:08:00"),{...w("d","13:00:00","13:02:00"),probable_people_count:0},{...w("e","13:05:00","13:06:00"),probable_people_count:1}];
 const h=peopleByHour(rows,s=>Number(s.slice(11,13)));
 assert.equal(h.length,24);
 assert.deepEqual(h[12],{people:5,unknown:1});
 assert.deepEqual(h[13],{people:1,unknown:1});
 assert.deepEqual(h[11],{people:0,unknown:0});
});
test("sale analysis stays tied to a unique temporal candidate and never declares theft",()=>{
 const sale:DailySaleReference={state:"compatible",title:"Estimativa compatível",summary:"Estimativa visual",sold:2,found:2,cancelledUnits:0,itemCancellation:false};
 const candidate={kind:"sale" as const,count:1,factId:"1"};
 assert.equal(periodCategory(candidate,sale,false),"compatible");
 assert.equal(periodCategory(candidate,{...sale,state:"difference"},false),"difference");
 assert.equal(periodCategory(candidate,{...sale,itemCancellation:true,cancelledUnits:1},false),"cancelled");
 assert.equal(periodCategory(candidate,undefined,false),"review");
 assert.equal(periodCategory({kind:"unmatched",count:0},sale,false),"unmatched");
 assert.equal(periodCategory({kind:"ambiguous",count:2},sale,false),"ambiguous");
 assert.equal(periodCategory({kind:"cancelled",count:1},undefined,false),"cancelled");
 assert.equal(periodCategory(candidate,sale,true),"visual");
});

import {periodSelection,periodRows,periodNavigation,periodHref,reportedPeriodItems,periodDescription} from "../src/pdv-legal/rubi-daily-review.ts";
test("independent review and sale filters and ordered navigation match the list across pages",()=>{
 const rows=Array.from({length:23},(_,i)=>w(String(i),"12:"+String(i).padStart(2,"0")+":00","12:"+String(i).padStart(2,"0")+":30"));
 const candidates=new Map(rows.map(x=>[x.id,{kind:"cancelled" as const,count:1,factId:"sale-"+x.id}]));
 const data={rows,candidates,saleReferences:new Map(),visualReviews:new Map([["10","Confira o movimento"]])};
 const s=periodSelection("2026-12-30",{review:"cancelled",fiscal:"cancelled",hour:"12",page:"2"});
 assert.equal(periodRows(data,s).length,23);
 const n=periodNavigation(data,s,"2");
 assert.equal(n?.page,2);assert.equal(n?.previous?.w.id,"3");assert.equal(n?.next?.w.id,"1");
 assert.equal(periodRows(data,{...s,fiscal:"sale"}).length,0);
 assert.equal(periodRows(data,{...s,hour:"13"}).length,0);
 assert.equal(periodNavigation(data,{...s,fiscal:"sale"},"2"),null);
 assert.match(periodHref(s,"2"),/review=cancelled&fiscal=cancelled&hour=12&page=2/);
 assert.equal(periodSelection("2026-12-30",{review:"invalid",hour:"99",page:"-1"}).review,"all");
});
test("reported unpaid items are projected without declaring them sold or duplicating a quantity",()=>{
 assert.deepEqual(reportedPeriodItems([{name:"Produto",quantityMilli:"1500",occurrences:2}]),[{name:"Produto",quantity:3}]);
 assert.equal(reportedPeriodItems([{name:"Produto",quantityMilli:"10.5",occurrences:1}]),null);
 assert.equal(reportedPeriodItems([]),null);
 assert.equal(reportedPeriodItems([{name:"",quantityMilli:"1000",occurrences:1}]),null);
 assert.match(periodDescription({kind:"unmatched",count:0},undefined,undefined),/Nenhuma venda de caixa localizada/);
});

import {dailyPeriodOrdinals,periodSummaryMetrics} from "../src/pdv-legal/rubi-daily-review.ts";
test("chronological period numbers do not depend on list filters or reverse display order",()=>{
 const rows=[w("c","12:10:00","12:12:00"),w("a","12:00:00","12:01:00"),w("b","12:00:00","12:02:00")];
 assert.deepEqual([...dailyPeriodOrdinals(rows)],[["a",1],["b",2],["c",3]]);
});
test("card fiscal figures are labeled as time references, not a verified visit",()=>{
 const sale:DailySaleReference={state:"difference",title:"Divergência",summary:"",sold:2,found:3,cancelledUnits:1,itemCancellation:true,totalAmount:10};
 const m=periodSummaryMetrics(sale);
 assert.ok(m.includes("Vendidos no horário: 2"));assert.ok(m.includes("Encontrados no caixa: 3"));assert.ok(m.includes("Cancelados: 1"));
 assert.deepEqual(periodSummaryMetrics(undefined),[]);
});

test("a visit crossing from the previous day competes for a midnight receipt without creating a duplicate card",()=>{
 const from="2026-12-31T00:00:00-03:00",to="2027-01-01T00:00:00-03:00";
 const visible={...w("today","00:00:00","00:02:00"),started_at:from,ended_at:"2026-12-31T00:02:00-03:00"};
 const previous={...w("previous","23:58:00","23:59:59"),ended_at:"2026-12-31T00:03:00-03:00"};
 const fact={...f("1","00:01:00","Sucesso","tef"),at:"2026-12-31T00:01:00-03:00"};
 const result=dailyCandidates([visible],[fact],true,{from,to,competitors:[previous]});
 assert.deepEqual([...result],[[visible.id,{kind:"ambiguous",count:1}]]);
 assert.equal(dailyCandidates([visible],[fact],true,{from,to,competitors:[]}).get(visible.id)?.kind,"sale");
});
test("an unresolved overlapping period blocks unique attribution without appearing as a second card",()=>{
 const from=at("00:00:00"),to="2026-12-31T00:00:00-03:00";
 const visible=w("a","12:00:00","12:02:00"),other={...w("b","12:00:30","12:01:30"),status:"open"};
 const r=dailyCandidates([visible],[f("f","12:01:00","Sucesso","tef")],true,{from,to,competitors:[other]});
 assert.deepEqual([...r],[["a",{kind:"ambiguous",count:1}]]);
});
test("a visit ending on or after the following midnight cannot be reconciled with only the first day's file",()=>{
 const from=at("00:00:00"),to="2026-12-31T00:00:00-03:00";
 const crosses={...w("a","23:58:00","23:59:00"),ended_at:"2026-12-31T00:03:00-03:00"};
 const edge={...w("b","23:50:00","23:59:00"),ended_at:to};
 const regular=w("c","23:54:00","23:55:00");
 const result=dailyCandidates([crosses,edge,regular],[],true,{from,to,competitors:[]});
 assert.deepEqual([...result.values()].map(x=>x.kind),["ambiguous","ambiguous","unmatched"]);
});
test("out-of-day facts never get attributed to a period in the selected report",()=>{
 const from=at("00:00:00"),to="2026-12-31T00:00:00-03:00";
 const edge={...w("a","23:58:00","23:59:59"),ended_at:to};
 const result=dailyCandidates([edge],[{...f("f","00:00:00","Sucesso","tef"),at:to}],true,{from,to,competitors:[]});
 assert.deepEqual(result.get("a"),{kind:"ambiguous",count:0});
});
