import test from "node:test";
import assert from "node:assert/strict";
import { COMPLETE_TEMPORAL_EVIDENCE_GOAL, orderCompleteTemporalEvidence, usesCompleteTemporalEvidence } from "../src/lib/complete-temporal-evidence";

test("complete temporal evidence requires explicit matching camera profile", () => {
  const profile={cameraId:"camera-a",monitoringGoals:[COMPLETE_TEMPORAL_EVIDENCE_GOAL]};
  assert.equal(usesCompleteTemporalEvidence("camera-a",profile),true);
  assert.equal(usesCompleteTemporalEvidence("camera-b",profile),false);
  assert.equal(usesCompleteTemporalEvidence("camera-a",{...profile,monitoringGoals:["another goal"]}),false);
});
test("all authorized frames, including the extra frame, survive in chronological order", () => {
  const frames=[{label:"end",capturedAt:"2026-12-17T21:25:00Z"},{label:"extra",capturedAt:"2026-12-17T21:24:21Z"},{label:"start",capturedAt:"2026-12-17T21:24:00Z"},{label:"peak",capturedAt:"2026-12-17T21:24:40Z"}];
  const result=orderCompleteTemporalEvidence(frames);
  assert.deepEqual(result.map(f=>f.label),["start","extra","peak","end"]);
  assert.deepEqual(frames.map(f=>f.label),["end","extra","start","peak"]);
  assert.deepEqual(orderCompleteTemporalEvidence(frames.slice(1,2)),frames.slice(1,2));
});
test("selector itself has no fixed quantity ceiling", () => {
  const evidence=Array.from({length:12},(_,i)=>({id:i,capturedAt:new Date(1700000000000+i*1000).toISOString()})).reverse();
  assert.deepEqual(orderCompleteTemporalEvidence(evidence).map(f=>f.id),Array.from({length:12},(_,i)=>i));
});
