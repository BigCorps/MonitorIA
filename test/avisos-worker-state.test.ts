import test from "node:test";
import assert from "node:assert/strict";
import { avisoPilotRuntimeAuthorized } from "../src/avisos/worker-state";

test("two approved pilots can run without changing the global sending budget", () => {
  const state={deliveryEnabled:true,globalDailyLimit:3,enabledPilotCount:2};
  assert.equal(avisoPilotRuntimeAuthorized(state),true);
  assert.equal(avisoPilotRuntimeAuthorized({...state,enabledPilotCount:1}),true);
  assert.equal(state.globalDailyLimit,3);
});

test("missing, disabled and malformed runtime authorization fails closed", () => {
  const state={deliveryEnabled:true,globalDailyLimit:3,enabledPilotCount:2};
  for(const invalid of [null,{}, {...state,deliveryEnabled:false},
    ...[0,-1,1.5,NaN,Infinity,"2",null].map(enabledPilotCount=>({...state,enabledPilotCount})),
    ...[0,-1,11,1.5,NaN,Infinity,"3",null].map(globalDailyLimit=>({...state,globalDailyLimit}))])
    assert.equal(avisoPilotRuntimeAuthorized(invalid),false);
});
