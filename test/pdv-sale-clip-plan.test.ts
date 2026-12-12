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

test("authorized cloud minute-collapsed timestamps retain real surrounding video; legacy stays unchanged",()=>{
 const sale={openedAt:"2026-12-12T21:07:00Z",receivedAt:"2026-12-12T21:07:00Z"};
 const old=planPdvSaleClipParts(sale)[0]!;
 assert.equal(old.durationSeconds,20);assert.equal(old.estimatedStart,false);
 const wide=planPdvSaleClipParts(sale,{cloudMinuteWindow:true})[0]!;
 assert.equal(wide.durationSeconds,130);
 assert.equal(wide.clipStartsAt,"2026-12-12T21:06:00.000Z");
 assert.equal(wide.clipEndsAt,"2026-12-12T21:08:10.000Z");
 assert.equal(wide.estimatedStart,true);
 for(const openedAt of ["2026-12-12T21:06:30Z",null,"2026-12-12T21:07:01Z"]){
  const input={...sale,openedAt};
  assert.deepEqual(planPdvSaleClipParts(input,{cloudMinuteWindow:true}),planPdvSaleClipParts(input));
 }
 assert.deepEqual(planPdvSaleClipParts({openedAt:"2026-12-12T21:07:04Z",receivedAt:"2026-12-12T21:07:04Z"},{cloudMinuteWindow:true}),planPdvSaleClipParts({openedAt:"2026-12-12T21:07:04Z",receivedAt:"2026-12-12T21:07:04Z"}));
 const row={branch_code:"37766",terminal_id:"ABCDEF123456",sale_id:"one",opened_at:sale.openedAt,received_at:sale.receivedAt,registered_units:"0.000",cancelled_units:"2.000"};
 const binding={cameraId:"camera",zoneId:"zone",branchCode:"37766",terminalId:row.terminal_id,agentId:"agent",cloudMinuteWindow:true};
 assert.deepEqual(buildPdvSaleClipRows("org",[row],[binding],Date.parse("2026-12-12T21:07:30Z")),[]);
 const rows=buildPdvSaleClipRows("org",[row],[binding],Date.parse("2026-12-12T21:08:15Z"));
 assert.equal(rows.length,1);assert.equal(rows[0]?.estimated_start,true);
 assert.equal(rows[0]?.requested_start_at,wide.clipStartsAt);
 assert.equal(rows[0]?.requested_end_at,wide.clipEndsAt);
 assert.equal(rows[0]?.zone_id,"zone");
 const now=Date.parse("2026-12-12T21:09:00Z");
 const paid=buildPdvSaleClipRows("org",[{...row,registered_units:1,cancelled_units:0}],[binding],now);
 assert.equal(paid[0]?.requested_start_at,old.clipStartsAt);
 const adjacent={...row,sale_id:"other",opened_at:"2026-12-12T21:07:25Z",received_at:"2026-12-12T21:07:35Z"};
 const overlapping=buildPdvSaleClipRows("org",[row,adjacent],[binding],now);
 assert.equal(overlapping.find(x=>x.sale_id==="one")?.requested_start_at,old.clipStartsAt);

});
