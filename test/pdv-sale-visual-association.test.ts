import test from "node:test";
import assert from "node:assert/strict";
import {associatePdvSaleVisuals,pdvSaleWindow} from "../src/pdv-legal/sale-visual-association";

const sale=(key:string,terminalId:string,openedAt:string,receivedAt:string,zoneId="zone-a")=>({
 key,cameraId:"camera-a",branchCode:"37766",terminalId,zoneId,
 openedAt,receivedAt,cameraName:"Caixa",registeredUnits:2,cancelledUnits:0,totalAmount:10,hasItemCancellation:false,
});
const sequence=(sessionId:string,terminalId:string,startedAt:string,endedAt:string,zoneId="zone-a")=>({
 sessionId,cameraId:"camera-a",branchId:"37766",terminalId,zoneId,startedAt,endedAt,
});
test("a receipt shows camera evidence only for its exact physical POS terminal and zone",()=>{
 const first=sale("one","AAA","2026-11-11T18:48:00Z","2026-11-11T18:48:45Z");
 const second=sale("two","BBB","2026-11-11T18:48:00Z","2026-11-11T18:48:45Z","zone-b");
 const matches=associatePdvSaleVisuals([first,second],[
  sequence("right","AAA","2026-11-11T18:48:11Z","2026-11-11T18:48:29Z"),
  sequence("wrong-terminal","BBB","2026-11-11T18:48:11Z","2026-11-11T18:48:29Z"),
  sequence("wrong-zone","AAA","2026-11-11T18:48:11Z","2026-11-11T18:48:29Z","zone-b"),
 ]);
 assert.deepEqual(matches.get("one"),[{sessionId:"right",shared:false}]);
 assert.deepEqual(matches.get("two"),[]);
});
test("one camera sequence spanning two sales is explicitly marked shared, not certified",()=>{
 const sales=[
  sale("first","AAA","2026-11-11T18:33:00Z","2026-11-11T18:34:22Z"),
  sale("second","AAA","2026-11-11T18:35:00Z","2026-11-11T18:36:28Z"),
 ];
 const matches=associatePdvSaleVisuals(sales,[sequence("overlap","AAA","2026-11-11T18:33:47Z","2026-11-11T18:34:16Z")]);
 assert.equal(matches.get("first")?.[0]?.shared,true);
 assert.equal(matches.get("second")?.[0]?.shared,true);
});
test("invalid and distant fiscal windows never produce evidence links",()=>{
 assert.equal(pdvSaleWindow(sale("bad","AAA","2026-11-11T19:00:00Z","2026-11-11T18:00:00Z")),null);
 const matches=associatePdvSaleVisuals([sale("late","AAA","2026-11-11T18:00:00Z","2026-11-11T18:01:00Z")],[
  sequence("far","AAA","2026-11-11T19:01:00Z","2026-11-11T19:02:00Z"),
 ]);
 assert.deepEqual(matches.get("late"),[]);
});
