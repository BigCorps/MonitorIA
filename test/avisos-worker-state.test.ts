import test from "node:test";
import assert from "node:assert/strict";
import { avisoPilotRuntimeAuthorized } from "../src/avisos/worker-state";

test("GA worker does not depend on global or pilot volume limits",()=>{
 for (const state of [
   {deliveryEnabled:true,paidEnabled:true,globalDailyLimit:0,enabledPilotCount:0},
   {deliveryEnabled:true,paidEnabled:false},
   {deliveryEnabled:true,paidEnabled:true,globalDailyLimit:100000},
 ])
   assert.equal(avisoPilotRuntimeAuthorized(state),true);
});
test("missing or disabled runtime still fails closed",()=>{
 for (const invalid of [null,{}, {deliveryEnabled:false,paidEnabled:true},
   {deliveryEnabled:true},{deliveryEnabled:true,paidEnabled:"true"},
   {deliveryEnabled:true,paidEnabled:1}])
   assert.equal(avisoPilotRuntimeAuthorized(invalid),false);
});
