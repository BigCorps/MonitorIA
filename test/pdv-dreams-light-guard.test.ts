import test from "node:test";
import assert from "node:assert/strict";
import { AnalyzedEventSchema } from "../src/contracts/analyzed-event.js";
import { EmptySceneComplexity } from "../src/contracts/scene-intelligence.js";
import { guardDreamsPdvUnverifiedObjectChange } from "../src/lib/event-analysis.js";

const dreams={organizationId:"551ce365-83ed-40b4-9b28-574e0adb228f",cameraId:"0d161b00-3643-4908-a40b-e22f90f16c2e"};
const other={...dreams,organizationId:"11111111-1111-4111-8111-111111111111"};

function event(label="produto/embalagem não especificada"){
 return AnalyzedEventSchema.parse({
  schemaVersion:"1.5",
  headline:"Objeto removido do PDV direito",
  primaryEventType:"object_removed",
  summary:"Objeto retirado durante atividade de pessoa.",
  observations:[{type:"object_removed",offsetSeconds:0,description:"Suposta retirada",zoneIds:[],confidence:0.92}],
  people:[],vehicles:[],
  objects:[{localTrackId:"obj1",label,color:null,state:"removed",zoneIds:[],confidence:0.88}],
  stateObservations:[],sessionSignals:[],entityRelations:[],
  sceneComplexity:{...EmptySceneComplexity,notes:[],visiblePersonCount:0,simultaneousActionCount:1},
  zoneIds:[],tags:[],confidence:0.92,requiresReview:false,reviewReasons:[],
 });
}

test("Dreams lighting/unspecified product does not become confirmed removal",()=>{
 const result=guardDreamsPdvUnverifiedObjectChange(event(),dreams);
 assert.equal(result.primaryEventType,"scene_change");
 assert.equal(result.requiresReview,true);
 assert.equal(result.confidence,0.34);
 assert.equal(result.objects.length,0);
 assert.equal(result.observations.length,0);
 assert.ok(result.reviewReasons.includes("pdv_unverified_object_change"));
 assert.match(result.summary,/não comprova movimentação/);
});

test("other organizations keep normal analyzed events",()=>{
 const before=event();
 assert.deepEqual(guardDreamsPdvUnverifiedObjectChange(before,other),before);
});

test("identified products retain their original classification",()=>{
 const before=event("garrafa de água identificável");
 assert.deepEqual(guardDreamsPdvUnverifiedObjectChange(before,dreams),before);
});

test("visible people prevent automatic downgrade; human review can still decide",()=>{
 const before=event();
 before.sceneComplexity.visiblePersonCount=1;
 assert.deepEqual(guardDreamsPdvUnverifiedObjectChange(before,dreams),before);
});

test("idempotent: reviewed scene change is not modified again",()=>{
 const once=guardDreamsPdvUnverifiedObjectChange(event(),dreams);
 assert.deepEqual(guardDreamsPdvUnverifiedObjectChange(once,dreams),once);
});
