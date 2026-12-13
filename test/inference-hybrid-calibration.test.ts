import assert from "node:assert/strict";
import test from "node:test";
import { profileCalibration } from "../src/vision/inference-hybrid";

const camera = "702c5a88-92d7-4c99-89be-6db4df5e4611";
const region = {id:"39a34144-ea56-4601-8488-4d9bf5a08c22",name:"Balcão",type:"general",description:"",
  polygon:[{x:.1,y:.2},{x:.4,y:.2},{x:.4,y:.5},{x:.1,y:.5}]};
const manifest = [{storage_asset_id:camera,frame_label:"start" as const,captured_at:"2026-12-07T00:00:00Z",
  content_sha256:"a".repeat(64),width:640,height:360}];

function frozen(zones: unknown[]) {
  return {profileVersion:1,cameraProfile:{cameraId:camera,profileVersion:1,timezone:"America/Sao_Paulo",
    environmentDescription:"Comércio",monitoringGoals:["Monitoramento"],ignoreInstructions:[],zones}};
}

test("reuses a valid polygon without asking for a line on a general zone", () => {
  const result=profileCalibration(frozen([region]),camera,manifest,{profileVersion:1,width:640,height:360,lines:[]});
  assert.deepEqual(result.flags,[]);
  assert.deepEqual(result.rules,{presenceZonesOnly:true,zones:[{id:region.id,polygon:[[.1,.2],[.4,.2],[.4,.5],[.1,.5]]}]});
});

test("exit polygons require direction and unknown framing keeps spatial rules off", () => {
  assert.ok(profileCalibration(frozen([{...region,type:"entry"}]),camera,manifest).flags.includes("line_review"));
  const unknown = profileCalibration(frozen([region]),camera,manifest.map(row=>({...row,width:null,height:null})));
  assert.ok(unknown.flags.includes("framing_review"));
  assert.deepEqual(unknown.rules,{});
});

test("an exclusion is projected without disabling the other operational zones", () => {
  const excluded = {...region,id:"7aa34144-ea56-4601-8488-4d9bf5a08c22",name:"Área ignorada",type:"ignore"};
  const result = profileCalibration(frozen([region,excluded]),camera,manifest);
  assert.deepEqual(result.flags,["ignore_zone"]);
  assert.deepEqual(result.rules,{
    presenceZonesOnly:true,
    zones:[{id:region.id,polygon:[[.1,.2],[.4,.2],[.4,.5],[.1,.5]]}],
    ignoreZones:[{id:excluded.id,polygon:[[.1,.2],[.4,.2],[.4,.5],[.1,.5]]}],
  });
  assert.equal(result.profileContext.environmentDescription,"Comércio");
  assert.equal(result.profileContext.operationalContext,"commerce");
  assert.equal(result.profileContext.intelligenceMode,"auto");
  assert.equal(result.profileContext.zones[1].type,"ignore");
});
