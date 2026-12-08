import test from "node:test";
import assert from "node:assert/strict";
import { AnalyzedEventSchema } from "../src/contracts/analyzed-event";
import { projectPilot } from "../src/vision/inference-pilot-projection.mjs";
const person={type:"person_present",observedClass:"person",confidence:.9,windowsWithSupport:3};
test("no invented entities and coverage requires review",()=>{const p=projectPilot({test_status:"observed",people_peak:2,facts:[person],coverage:{gaps:["capture_gap"]},calibration:["framing_review"]});const e=AnalyzedEventSchema.parse(p.event);assert.equal(e.sceneComplexity.visiblePersonCount,2);assert.equal(e.people.length,0);assert.equal(e.entityRelations.length,0);assert.equal(p.quality.status,"review_required");assert.equal(e.requiresReview,true);});
test("deadline never projected as detected presence",()=>{const e=AnalyzedEventSchema.parse(projectPilot({test_status:"deadline",people_peak:9,facts:[person]}).event);assert.equal(e.people.length,0);assert.equal(e.sceneComplexity.visiblePersonCount,0);assert.equal(e.observations.length,0);});
test("isolated projection refuses unsupported actions",()=>{const p=projectPilot({test_status:"observed",people_peak:2,facts:[person,{type:"person_entered",ruleCode:"line_crossing",confidence:.9,windowsWithSupport:3}],coverage:{gaps:[]},calibration:["framing_review"]});const e=AnalyzedEventSchema.parse(p.event);assert.equal(e.primaryEventType,"person_present");assert.equal(e.entityRelations.length,0);});

test("missing coverage is not a local candidate",()=>{const p=projectPilot({test_status:"observed",facts:[{type:"other",ruleCode:"presence",observedClass:"chair",confidence:.9,windowsWithSupport:3}],calibration:[],temporal:{schemaVersion:"monitoria-hybrid-temporal/1",observations:[],appearance:[],limitations:["sampled_evidence","detector_can_miss_objects","appearance_unknown"]}});assert.equal(p.quality.status,"review_required");assert.ok(p.quality.reasons.includes("coverage_incomplete"));});
