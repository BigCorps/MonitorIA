import assert from "node:assert/strict";
import test from "node:test";
import { eligibleAutoMarketProfile, hasNoFiscalBinding } from "../src/lib/ordinary-auto-market";
import type { AuthenticatedAgentCamera } from "../src/lib/agent-camera";
import { MARKET_JOURNEY_GOAL } from "../src/lib/dreams-market-visual-pilot";

test("explicit merchandise and access profile, never infer camera eligibility by name", () => {
  const profile = { cameraId: "cam", monitoringGoals: [MARKET_JOURNEY_GOAL], zones: [
    { type:"entry" }, { type:"general", personRoleHint:"customer" },
    { type:"general", description:"Expositor [monitoria:mercadorias]" },
  ] };
  assert.equal(eligibleAutoMarketProfile(profile, "cam"), true);
  assert.equal(eligibleAutoMarketProfile(profile, "other"), false);
  assert.equal(eligibleAutoMarketProfile({...profile, monitoringGoals:[]}, "cam"), false);
  for (const zone of profile.zones) assert.equal(eligibleAutoMarketProfile({...profile, zones:profile.zones.filter(z=>z!==zone)}, "cam"), false);
  assert.equal(eligibleAutoMarketProfile({...profile, zones:[...profile.zones.slice(0,2), {type:"ignore",description:"[monitoria:mercadorias]"}]}, "cam"), false);
});

test("any official or local fiscal binding, including no-receipt cases, blocks automation", async () => {
  const mock = (official:unknown, local:unknown) => {
    const db={from(table:string) { const chain={
      select(){return chain;}, eq(){return chain;},
      limit(){return Promise.resolve(table === "pdv_legal_camera_bindings" ? official : local);}
    }; return chain; }};
    return {camera:{id:"cam", organizationId:"org"},supabase:db} as unknown as AuthenticatedAgentCamera;
  };
  const empty={data:[],error:null}, bound={data:[{camera_id:"cam"}],error:null};
  assert.equal(await hasNoFiscalBinding(mock(empty,empty),"cam"),true);
  assert.equal(await hasNoFiscalBinding(mock(bound,empty),"cam"),false);
  assert.equal(await hasNoFiscalBinding(mock(empty,bound),"cam"),false);
  assert.equal(await hasNoFiscalBinding(mock({data:null,error:"unknown"},empty),"cam"),false);
  assert.equal(await hasNoFiscalBinding(mock(empty,empty),"different"),false);
});
