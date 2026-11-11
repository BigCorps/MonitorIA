import test from "node:test";
import assert from "node:assert/strict";
import {temporalProcessingFailureDiagnostic} from "../src/pdv-legal/temporal-session-executor";

test("PDV processing diagnostics expose only a bounded stage, timing, and call ambiguity",()=>{
 const before=temporalProcessingFailureDiagnostic("resolve_frames",15000.53,false,64);
 assert.deepEqual(before,{stage:"resolve_frames",elapsedMs:15001,providerCallMayHaveStarted:false,frameCount:64});
 const after=temporalProcessingFailureDiagnostic("commit",Infinity,true,64);
 assert.deepEqual(after,{stage:"commit",elapsedMs:null,providerCallMayHaveStarted:true,frameCount:64});
 assert.deepEqual(temporalProcessingFailureDiagnostic("provider",999999,false,999),{
  stage:"provider",elapsedMs:180000,providerCallMayHaveStarted:false,frameCount:null
 });
 assert.deepEqual(Object.keys(after).sort(),["elapsedMs","frameCount","providerCallMayHaveStarted","stage"]);
});

test("private paths, provider message contents and media are not included in failure logs",async()=>{
 const fs=await import("node:fs/promises");
 const source=await fs.readFile(new URL("../src/pdv-legal/temporal-session-executor.ts",import.meta.url),"utf8");
 assert.match(source,/console\.warn\("pdv_temporal_processing_unavailable",temporalProcessingFailureDiagnostic\(/);
 assert.match(source,/console\.warn\("pdv_temporal_commit_not_accepted",temporalProcessingFailureDiagnostic\(/);
 assert.doesNotMatch(source,/console\.warn\([^\n]*(?:error\.message|sequence\.sessionId|sequence\.cameraId|raw|imageBase64)/);
});
