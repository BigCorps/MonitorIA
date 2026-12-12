import test from "node:test";
import assert from "node:assert/strict";
import {activityWindow,hasCommittedWindow,observedCheckoutZones,CHECKOUT_NO_RECEIPT_TITLE} from "../src/pdv-legal/checkout-activity-policy";
const now=Date.parse("2026-12-12T16:00:00Z");
test("no premature absence classification before fiscal grace period",()=>{
 assert.equal(activityWindow("2026-12-12T15:50:00Z","2026-12-12T15:51:00Z",now),null);
 assert.equal(activityWindow("bad","2026-12-12T15:40:00Z",now),null);
 assert.deepEqual(activityWindow("2026-12-12T15:30:00Z","2026-12-12T15:32:00Z",now),{from:"2026-12-12T15:25:00.000Z",to:"2026-12-12T15:37:00.000Z"});
});
test("only continuous fiscal coverage supports a no-record label",()=>{
 const window={from:"2026-12-12T15:25:00Z",to:"2026-12-12T15:37:00Z"};
 const first={window_from:"2026-12-12T15:24:00Z",window_to:"2026-12-12T15:31:00Z"};
 const second={window_from:"2026-12-12T15:30:00Z",window_to:"2026-12-12T15:38:00Z"};
 assert.equal(hasCommittedWindow(window,[second,first]),true);
 assert.equal(hasCommittedWindow(window,[first]),false);
 assert.equal(hasCommittedWindow(window,[first,{...second,window_from:"2026-12-12T15:32:00Z"}]),false);
 assert.equal(hasCommittedWindow(window,[]),false);
});
test("a person must be actually observed in a mapped checkout zone",()=>{
 const zones=new Set(["left","right"]);
 assert.deepEqual([...observedCheckoutZones([{confidence:0.8,zoneIds:["entry","left"]},{confidence:0.4,zoneIds:["right"]}],zones)],["left"]);
 assert.deepEqual([...observedCheckoutZones([{confidence:0.8,zoneIds:["entry"]}],zones)],[]);
 assert.deepEqual([...observedCheckoutZones(null,zones)],[]);
 assert.equal(CHECKOUT_NO_RECEIPT_TITLE,"Atividade sem venda ou cancelamento");
});
