import assert from "node:assert/strict";
import test from "node:test";
import { purgeTrialMetadataBatches } from "../src/lib/trial-purge-batches";

const trialId="trial";
const pending=(n:number)=>({success:true,status:"pending",trialId,eventsDeleted:n});
const done={success:true,status:"purged",trialId,eventsDeleted:0};

test("trial cron only finalizes on explicit confirmation, limits attempts and counts actual batch deletes",async()=>{
  const results=[pending(100),pending(32),done];
  let n=0;
  const final=await purgeTrialMetadataBatches(trialId,0,async limit=>{
    assert.equal(limit,100);return results[n++];
  },()=>0);
  assert.deepEqual(final,{status:"purged",batches:3,batchEventsDeleted:132,purge:done});
  let calls=0;
  const partial=await purgeTrialMetadataBatches(trialId,0,async()=>{calls++;return pending(100)},()=>0);
  assert.equal(partial.status,"metadata_pending");assert.equal(calls,3);assert.equal(partial.batchEventsDeleted,300);
});

test("trial cron respects the start budget, preserves a pending status and rejects ambiguous or failed results",async()=>{
  let called=0;
  const stopped=await purgeTrialMetadataBatches(trialId,0,async()=>{called++;return done},()=>30_000);
  assert.equal(stopped.status,"metadata_pending");assert.equal(called,0);
  for(const invalid of [null,{}, {...done,status:"unknown"}, {...done,trialId:"other"}, {...pending(1),eventsDeleted:101}, {...done,success:false}]){
    await assert.rejects(purgeTrialMetadataBatches(trialId,0,async()=>invalid,()=>0),/trial_purge_invalid_result/);
  }
  await assert.rejects(purgeTrialMetadataBatches(trialId,0,async()=>{throw Error("timeout")},()=>0),/timeout/);
});
