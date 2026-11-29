import test from "node:test";import assert from "node:assert/strict";
import {RETENTION_POLICIES,retentionExpiresAt} from "../src/retention/policy";
import {planSupportsClips,clipRetentionDaysForPlan,clipDurationForEvent} from "../src/clips/policy";
test("commercial video retention follows each plan without changing images or metadata",()=>{
 const now=new Date("2026-11-29T00:00:00Z");
 for(const [code,days,photos] of [["basic",3,1],["standard",7,2],["intensive",30,3]] as const){
  assert.equal(planSupportsClips(code),true);assert.equal(clipRetentionDaysForPlan(code),days);
  assert.equal(RETENTION_POLICIES[code].clipRetentionDays,days);
  assert.equal(RETENTION_POLICIES[code].clipEnabled,true);
  assert.equal(RETENTION_POLICIES[code].longTermKeyframes,photos);
  assert.equal(RETENTION_POLICIES[code].metadataRetentionDays,365);
  assert.equal(retentionExpiresAt(now,days).getTime()-now.getTime(),days*86400000);
 }
 assert.equal(planSupportsClips("blocked"),false);assert.equal(planSupportsClips(null),false);
 assert.equal(clipDurationForEvent({startedAt:now,endedAt:new Date(now.getTime()+600000)}),310);
});
