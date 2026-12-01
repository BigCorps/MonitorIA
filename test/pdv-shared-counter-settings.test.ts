import test from "node:test";
import assert from "node:assert/strict";
import {sharedPdvPair,sharedPdvEnabled,sharedPdvMetadata} from "../src/pdv-legal/shared-counter-settings";
const org="org",auth=JSON.stringify([{organizationId:org,branchId:"1",terminalIds:["AAA","BBB"]}]);
const bindings=[{zone_id:"left",branch_code:"1",terminal_id:"AAA",status:"draft"},{zone_id:"right",branch_code:"1",terminal_id:"BBB",status:"draft"}];
const zones=[{id:"left",name:"PDV esquerdo",zone_type:"service"},{id:"right",name:"PDV direito",zone_type:"service"}];
test("shared setting appears only for two distinct authorized terminals and service zones",()=>{
 assert.ok(sharedPdvPair(bindings,zones,org,auth));
 assert.equal(sharedPdvPair(bindings.slice(0,1),zones,org,auth),null);
 assert.equal(sharedPdvPair([...bindings,{...bindings[0]!,zone_id:"third"}],zones,org,auth),null);
 assert.equal(sharedPdvPair([bindings[0]!,{...bindings[1]!,terminal_id:"AAA"}],zones,org,auth),null);
 assert.equal(sharedPdvPair([bindings[0]!,{...bindings[1]!,branch_code:"2"}],zones,org,auth),null);
 assert.equal(sharedPdvPair(bindings,[zones[0]!,{...zones[1]!,zone_type:"ignore"}],org,auth),null);
 assert.equal(sharedPdvPair(bindings,zones,"other",auth),null);
});
test("enable retains existing date and metadata; disable removes only shared option",()=>{
 const pair=sharedPdvPair(bindings,zones,org,auth)!;
 const before={manualEdits:true,zoneRealignment:{saved:true}};
 const time="2026-12-01T01:45:07Z",later="2026-12-02T01:45:07Z";
 const enabled=sharedPdvMetadata(before,pair,true,time);
 assert.equal(sharedPdvEnabled(enabled.sharedPdvReview,pair),true);
 assert.deepEqual(sharedPdvMetadata(enabled,pair,true,later),enabled);
 assert.deepEqual(sharedPdvMetadata(enabled,pair,false,later),before);
 assert.equal(sharedPdvEnabled({...enabled.sharedPdvReview as object,zoneIds:["left","foreign"]},pair),false);
});
