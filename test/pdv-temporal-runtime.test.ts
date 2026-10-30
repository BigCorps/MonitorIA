import test from "node:test";import assert from "node:assert/strict";
import {runCurrentPdvTemporalSequence,runCurrentPdvTemporalCycle} from "../src/pdv-legal/temporal-runtime";
test("current web temporal runtime OFF never needs Linux, provider or database credentials",async()=>{
 const old=process.env.PDV_TEMPORAL_API_ENABLED;delete process.env.PDV_TEMPORAL_API_ENABLED;
 try{assert.deepEqual(await runCurrentPdvTemporalSequence(null),{status:"off"});assert.deepEqual(await runCurrentPdvTemporalCycle(),{status:"off"});}
 finally{if(old!==undefined)process.env.PDV_TEMPORAL_API_ENABLED=old;}
});
