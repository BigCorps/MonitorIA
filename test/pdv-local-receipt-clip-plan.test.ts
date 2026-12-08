import assert from "node:assert/strict";
import test from "node:test";
import {planLocalPdvReceiptClips,type LocalPdvCaptureGrant} from "../src/pdv/local-receipt-clip-plan";
import {planPdvSaleClipParts} from "../src/pdv-legal/sale-clip-plan";
const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const start="2026-12-08T14:00:00Z",end="2026-12-09T14:00:00Z";
const openedAt="2026-12-08T14:01:00Z",receivedAt="2026-12-08T14:03:00Z";
const now=Date.parse("2026-12-08T14:04:00Z");
const grant:LocalPdvCaptureGrant={organizationId:id(1),agentId:id(2),moduleId:id(3),provider:"syndata",branchCode:"1",
  terminalId:"2",cameraId:id(4),zoneId:id(5),captureStartedAt:start,captureEndsAt:end};
const scope={id:id(3),provider:"syndata",branch_code:"1"};
const receipt={source:"syndata",branchCode:"1",terminalId:"2",saleId:"16011",openedAt,receivedAt,
  hasPaymentRecord:true,isReversed:false,registeredUnits:"1.000",cancelledUnits:"0.000",totalAmount:"7.99"};
const row={module_id:id(3),sale_id:"16011",terminal_id:"2",revision:1,receipt};
const bindings=[{module_id:id(3),terminal_id:"2",camera_id:id(4),zone_id:id(5)},
  {module_id:id(3),terminal_id:"1",camera_id:id(4),zone_id:id(6)}];
test("Syndata uses the exact same bounded video window as the PDV Legal planner",()=>{
  const result=planLocalPdvReceiptClips([scope,row,bindings],grant,now);
  assert.equal(result.status,"planned");
  assert.deepEqual(result.parts.map(p=>({partIndex:p.partIndex,partCount:p.partCount,clipStartsAt:p.clipStartsAt,
    clipEndsAt:p.clipEndsAt,durationSeconds:p.durationSeconds,estimatedStart:p.estimatedStart})),
    planPdvSaleClipParts({openedAt,receivedAt}));
  assert.ok(result.parts.every(p=>p.terminalId==="2"&&p.zoneId===id(5)&&p.provider==="syndata"));
  const next=planLocalPdvReceiptClips([scope,{...row,revision:2},bindings],grant,now);
  assert.deepEqual(result.parts.map(p=>p.identity),next.parts.map(p=>p.identity));
});
test("no camera-only match, no synthetic PDV Legal terminal, no cross-module or ambiguous zone",()=>{
  for(const changed of [{terminalId:"1"},{zoneId:id(6)},{moduleId:id(9)},{provider:"pdv_legal"},{cameraId:id(9)},{branchCode:"2"}]){
    assert.equal(planLocalPdvReceiptClips([scope,row,bindings],{...grant,...changed},now).status,"blocked");
  }
  assert.equal(planLocalPdvReceiptClips([scope,row,[...bindings,bindings[0]!]],grant,now).status,"blocked");
});
test("does not fabricate video before the test, after expiry, or outside the source buffer",()=>{
  assert.equal(planLocalPdvReceiptClips([scope,row,bindings],{...grant,captureStartedAt:receivedAt},now).status,"unavailable");
  assert.equal(planLocalPdvReceiptClips([scope,row,bindings],grant,Date.parse(end)).status,"blocked");
  assert.equal(planLocalPdvReceiptClips([scope,row,bindings],grant,Date.parse("2026-12-08T15:00:00Z")).status,"unavailable");
  assert.equal(planLocalPdvReceiptClips([scope,row,bindings],grant,Date.parse(receivedAt)).status,"waiting");
});
