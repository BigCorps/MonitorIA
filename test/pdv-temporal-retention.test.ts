import test from "node:test";import assert from "node:assert/strict";import {expiredTemporalPaths,cleanupCurrentPdvTemporalFrames} from "../src/pdv-legal/temporal-retention";
const org="00000000-0000-4000-8000-000000000001",session="00000000-0000-4000-8000-000000000002";
test("retention paths cannot cross organization/session or accept arbitrary storage paths",()=>{
 const frames=[org,session].map(evidenceId=>({evidenceId,sha256:"a".repeat(64),storagePath:`${org}/${session}/${evidenceId}/${"a".repeat(64)}.jpg`}));
 assert.equal(expiredTemporalPaths(org,session,frames).length,2);
 assert.throws(()=>expiredTemporalPaths(session,session,frames),/invalid/);
 assert.throws(()=>expiredTemporalPaths(org,session,[frames[0],frames[0]]),/invalid/);
});
test("retention is OFF without privileged reads",async()=>{const old=process.env.PDV_TEMPORAL_RETENTION_ENABLED;delete process.env.PDV_TEMPORAL_RETENTION_ENABLED;try{assert.deepEqual(await cleanupCurrentPdvTemporalFrames(),{status:"off",removed:0});}finally{if(old!==undefined)process.env.PDV_TEMPORAL_RETENTION_ENABLED=old;}});
