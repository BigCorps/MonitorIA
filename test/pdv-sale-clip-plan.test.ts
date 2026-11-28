import test from "node:test";
import assert from "node:assert/strict";
import {planPdvSaleClipParts,pdvSaleClipCompleteness,buildPdvSaleClipRows} from "../src/pdv-legal/sale-clip-plan";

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

test("server can plan a sale before the Agent contacts it, with stable unique keys",()=>{
 const org="org",now=Date.parse("2026-11-27T16:00:00Z");
 const sale={branch_code:"37766",terminal_id:"ABCDEF123456",sale_id:"sale-1",opened_at:"2026-11-27T15:58:00Z",received_at:"2026-11-27T15:58:30Z"};
 const binding={cameraId:"camera",zoneId:"zone",branchCode:"37766",terminalId:"ABCDEF123456",agentId:"offline-agent"};
 const rows=buildPdvSaleClipRows(org,[sale],[binding],now);
 assert.equal(rows.length,1);
 assert.equal(rows[0]?.status,"pending");
 assert.equal(rows[0]?.agent_id,"offline-agent");
 assert.deepEqual(buildPdvSaleClipRows(org,[sale],[binding],now),rows);
 assert.deepEqual(buildPdvSaleClipRows(org,[sale],[binding,{...binding,agentId:"other"}],now),[]);
 assert.deepEqual(buildPdvSaleClipRows(org,[sale],[],now),[]);
 assert.equal(buildPdvSaleClipRows(org,[sale],[binding],now+36*60_000)[0]?.status,"unavailable");
 assert.equal(buildPdvSaleClipRows(org,[sale],[binding],now+36*60_000)[0]?.error_code,"source_expired_before_request");
 assert.deepEqual(buildPdvSaleClipRows(org,[sale],[binding],Date.parse(sale.received_at)),[]);
});
