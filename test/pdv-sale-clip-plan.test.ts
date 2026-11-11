import test from "node:test";
import assert from "node:assert/strict";
import {planPdvSaleClipParts,pdvSaleClipCompleteness} from "../src/pdv-legal/sale-clip-plan";

test("every fiscal sale requests actual video covering its opened and received period",()=>{
 const parts=planPdvSaleClipParts({
  openedAt:"2026-11-11T18:48:00Z",receivedAt:"2026-11-11T18:48:45Z"});
 assert.equal(parts.length,1);
 assert.equal(parts[0]?.clipStartsAt,"2026-11-11T18:47:50.000Z");
 assert.equal(parts[0]?.clipEndsAt,"2026-11-11T18:48:55.000Z");
 assert.equal(parts[0]?.durationSeconds,65);
 assert.equal(parts[0]?.estimatedStart,false);
});
test("longer receipts are split into bounded nonoverlapping MP4s",()=>{
 const parts=planPdvSaleClipParts({
  openedAt:"2026-11-11T18:00:00Z",receivedAt:"2026-11-11T18:10:45Z"});
 assert.equal(parts.length,4);
 assert.ok(parts.every(p=>p.durationSeconds<=180&&p.partCount===4));
 for(let i=1;i<parts.length;i++)assert.equal(parts[i]?.clipStartsAt,parts[i-1]?.clipEndsAt);
 assert.equal(parts.at(-1)?.clipEndsAt,"2026-11-11T18:10:55.000Z");
});
test("unknown opened time is explicit estimation; impossible durations fail closed",()=>{
 assert.equal(planPdvSaleClipParts({openedAt:null,receivedAt:"2026-11-11T18:48:45Z"})[0]?.estimatedStart,true);
 assert.deepEqual(planPdvSaleClipParts({openedAt:"2026-11-11T20:00:00Z",receivedAt:"2026-11-11T18:48:45Z"}),[]);
 assert.deepEqual(planPdvSaleClipParts({openedAt:"2026-11-11T18:00:00Z",receivedAt:"2026-11-11T19:00:00Z"}),[]);
});
test("customer video only displays as complete when every part has a ready object",()=>{
 assert.equal(pdvSaleClipCompleteness({parts:[{partIndex:0,partCount:2,status:"ready"},{partIndex:1,partCount:2,status:"ready"}]}),"ready");
 assert.equal(pdvSaleClipCompleteness({parts:[{partIndex:0,partCount:2,status:"ready"}]}),"incomplete");
 assert.equal(pdvSaleClipCompleteness({parts:[{partIndex:0,partCount:2,status:"ready"},{partIndex:1,partCount:2,status:"retry"}]}),"pending");
});
