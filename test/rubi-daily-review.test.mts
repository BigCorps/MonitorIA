import test from "node:test";
import assert from "node:assert/strict";
import {dailyCandidates,dailyFactCounts} from "../src/pdv-legal/rubi-daily-review.ts";
const at=(s:string)=>"2026-12-30T"+s+"-03:00";
const w=(id:string,start:string,end:string)=>({id,started_at:at(start),ended_at:at(end),status:"closed_by_inactivity",chapter_count:1});
const f=(id:string,time:string,status:string,channel:string)=>({id,at:at(time),status,channel});
test("only time overlap from the physical point of sale provides a review candidate, never proof of purchase",()=>{
 const windows=[w("a","12:00:00","12:02:00"),w("b","14:00:00","14:02:00"),w("c","15:00:00","15:02:00")];
 const facts=[f("1","12:01:00","Sucesso","tef"),f("2","14:01:00","Cancelada","tef"),f("3","15:01:00","Sucesso","ecommerce")];
 const r=dailyCandidates(windows,facts,true);
 assert.deepEqual([...r.values()], [{kind:"sale",count:1},{kind:"cancelled",count:1},{kind:"unmatched",count:0}]);
 assert.deepEqual(dailyFactCounts(facts),{sales:2,cancelled:1,pending:0,app:1});
});
test("overlapping observations, two facts in one window, incomplete read and unknown status stay ambiguous",()=>{
 const windows=[w("a","12:00:00","12:02:00"),w("b","12:01:00","12:03:00"),w("c","15:00:00","15:02:00")];
 const facts=[f("1","12:01:30","Sucesso","tef"),f("2","15:01:00","Pendente","tef"),f("3","15:01:01","Sucesso","tef")];
 assert.deepEqual([...dailyCandidates(windows,facts,true).values()].map(x=>x.kind),["ambiguous","ambiguous","ambiguous"]);
 assert.equal(dailyCandidates([windows[0]],[],false).get("a")?.kind,"ambiguous");
 assert.equal(dailyCandidates([windows[0]], [f("3","12:01:00","unknown","tef")],true).get("a")?.kind,"ambiguous");
});
