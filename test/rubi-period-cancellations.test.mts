import test from "node:test";
import assert from "node:assert/strict";
import {dailyCandidates,periodRows,periodSelection,unplacedCancellations} from "../src/pdv-legal/rubi-daily-review.ts";

const day="2026-12-31";
const at=(time:string)=>day+"T"+time+"-03:00";
const scope={from:at("00:00:00"),to:"2027-01-01T00:00:00-03:00",competitors:[]};
const w=(id:string,start:string,end:string)=>({id,started_at:at(start),ended_at:at(end),status:"closed_by_inactivity",chapter_count:1});
const f=(id:string,time:string,status="Cancelada",channel:string|null="tef")=>({id,at:at(time),status,channel});

test("multiple TEF transactions preserve cancellation times for both filters without assigning a receipt",()=>{
 const rows=[w("mixed","11:00:00","11:04:00"),w("other","11:05:00","11:07:00")];
 const facts=[f("sale","11:00:30","Sucesso"),f("c1","11:01:00"),f("mobile","11:01:15","Cancelada","ecommerce"),
  f("c2","11:02:00"),f("pending","11:02:30","Pendente"),f("other-sale","11:06:00","Sucesso")];
 const candidates=dailyCandidates(rows,facts,true,scope);
 const mixed=candidates.get("mixed");
 assert.equal(mixed?.kind,"ambiguous");
 assert.equal(mixed?.factId,undefined);
 assert.deepEqual(mixed?.cancelledTransactionTimes,[at("11:01:00"),at("11:02:00")]);
 const data={rows,candidates,saleReferences:new Map(),visualReviews:new Map([["mixed","Confira o movimento"]])};
 for(const filter of [{review:"cancelled"},{fiscal:"cancelled"},{review:"cancelled",fiscal:"cancelled"},{review:"visual",fiscal:"cancelled"}]){
  const result=periodRows(data,periodSelection(day,filter));
  assert.deepEqual(result.map(row=>row.w.id),["mixed"]);
  assert.equal(result[0].category,"visual");
 }
 assert.deepEqual(unplacedCancellations(rows,facts,true,scope),[]);
});

test("one TEF cancellation overlapping two visible windows stays a review hint on each window",()=>{
 const rows=[w("a","12:00:00","12:02:00"),w("b","12:01:00","12:03:00")];
 const facts=[f("c","12:01:40")];
 const candidates=dailyCandidates(rows,facts,true,scope);
 for(const row of rows){
  const c=candidates.get(row.id);
  assert.equal(c?.kind,"ambiguous");
  assert.equal(c?.factId,undefined);
  assert.deepEqual(c?.cancelledTransactionTimes,[facts[0].at]);
 }
 assert.deepEqual(unplacedCancellations(rows,facts,true,scope),[]);
});

test("a previous-day competitor blocks attribution without swallowing a cancellation outside the visible period",()=>{
 const previous={...w("previous","00:00:00","00:03:00"),started_at:"2026-12-30T23:58:00-03:00"};
 const bounds={...scope,competitors:[previous]};
 const rows=[w("current","00:01:00","00:02:00")];
 const facts=[f("outside","00:00:15"),f("inside","00:01:30"),f("later","17:00:00")];
 const candidates=dailyCandidates(rows,facts,true,bounds);
 assert.deepEqual([...candidates.keys()],["current"]);
 const current=candidates.get("current");
 assert.equal(current?.kind,"ambiguous");
 assert.equal(current?.factId,undefined);
 assert.deepEqual(current?.cancelledTransactionTimes,[facts[1].at]);
 assert.deepEqual(unplacedCancellations(rows,facts,true,bounds),[facts[0].at,facts[2].at]);
});

test("only in-day TEF cancellations can be displayed outside a visible period",()=>{
 const facts=[f("app","09:00:00","Cancelada","ecommerce"),f("missing","09:01:00","Cancelada",null),
  f("unknown","09:02:00","Cancelada","unknown"),f("pending","09:03:00","Pendente"),f("sale","09:04:00","Sucesso")];
 const rows=[w("other","09:00:00","09:02:00")];
 assert.deepEqual(dailyCandidates(rows,facts,true,scope).get("other")?.cancelledTransactionTimes??[],[]);
 assert.deepEqual(unplacedCancellations([],facts,true,scope),[]);
 const only=[f("single","10:00:00")];
 assert.deepEqual(unplacedCancellations([],only,true,scope),[only[0].at]);
 const single=[w("single","09:59:00","10:01:00")];
 const c=dailyCandidates(single,only,true,scope).get("single");
 assert.equal(c?.kind,"cancelled");
 assert.equal(c?.factId,"single");
 assert.deepEqual(unplacedCancellations(single,only,true,scope),[]);
});

test("incomplete reports, invalid timestamps and periods crossing midnight never imply a cancellation in a period",()=>{
 const rows=[w("a","22:00:00","22:03:00")];
 const facts=[f("one","22:00:30"),f("two","22:01:30"),f("unplaced","22:10:00")];
 assert.deepEqual(dailyCandidates(rows,facts,false,scope).get("a")?.cancelledTransactionTimes??[],[]);
 assert.deepEqual(unplacedCancellations(rows,facts,false,scope),[]);
 const invalid=[{...facts[0],at:"invalid"},{...facts[1],at:scope.to},{...facts[2],at:"2026-12-30T23:59:59-03:00"}];
 assert.deepEqual(unplacedCancellations([],invalid,true,scope),[]);
 const crossing=[{...w("edge","23:58:00","23:59:59"),ended_at:scope.to}];
 const edge=dailyCandidates(crossing,[f("edge","23:59:00")],true,scope).get("edge");
 assert.equal(edge?.kind,"ambiguous");
 assert.equal(edge?.factId,undefined);
 assert.deepEqual(edge?.cancelledTransactionTimes??[],[]);
});

test("a paused or invalid grant hides new times and a restored grant respects its fiscal visibility floor",()=>{
 const rows=[w("w","11:00:00","11:04:00")];
 const facts=[f("old-placed","11:00:00"),f("new-placed","11:02:00"),f("old","10:00:00"),f("new","12:00:00")];
 for(const cancellationFromMs of [null,NaN]){
  const denied={...scope,cancellationFromMs};
  assert.deepEqual(unplacedCancellations(rows,facts,true,denied),[]);
  assert.equal(dailyCandidates(rows,facts,true,denied).get("w")?.cancelledTransactionTimes,undefined);
 }
 const active={...scope,cancellationFromMs:Date.parse(at("11:02:00"))};
 assert.deepEqual(unplacedCancellations(rows,facts,true,active),[facts[3].at]);
 assert.deepEqual(dailyCandidates(rows,facts,true,active).get("w")?.cancelledTransactionTimes,[facts[1].at]);
});
