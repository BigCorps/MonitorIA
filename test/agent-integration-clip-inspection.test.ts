import test from "node:test";
import assert from "node:assert/strict";
import {integrationClipInspection} from "../agent/src/integrations/clip-inspection";
test("common Agent and missing assignment never inspect media",async()=>{
 const base={cameraId:"00000000-0000-4000-8000-000000000001",filePath:"/must-not-read.mp4",runId:"00000000-0000-4000-8000-000000000002",mediaSha256:"a".repeat(64)};
 assert.equal(await integrationClipInspection({...base,enabled:false,assignment:{}}),null);
 assert.equal(await integrationClipInspection({...base,enabled:true,assignment:null}),null);
});

test("authorized experimental inspection reports real media PTS without inventing an anchor",async()=>{
 const {mkdtemp,readFile,rm}=await import("node:fs/promises");const {tmpdir}=await import("node:os");const {join}=await import("node:path");
 const {execFileSync}=await import("node:child_process");const {createHash}=await import("node:crypto");
 const dir=await mkdtemp(join(tmpdir(),"integration-upload-test-"));
 try{
  const filePath=join(dir,"clip.mp4");execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","testsrc=size=64x64:rate=4:duration=1","-c:v","mpeg4",filePath]);
  const id="00000000-0000-4000-8000-000000000001",now=Date.now();
  const assignment={contractVersion:1,integrationId:id,organizationId:id,cameraId:id,zoneId:id,branchId:"37766",terminalId:"8CFE728B0857",enabled:true,validFrom:new Date(now-1000).toISOString(),expiresAt:new Date(now+60000).toISOString(),capabilities:["pdv_temporal_v1"],consentReference:"measured-ref",maxGapMs:500};
  const hash=createHash("sha256").update(await readFile(filePath)).digest("hex");
  const proof=await integrationClipInspection({enabled:true,assignment,cameraId:id,filePath,runId:id,mediaSha256:hash});
  assert.ok(proof);assert.equal(proof.anchor,null);assert.equal(proof.mediaSha256,hash);assert.equal(proof.mapping.length,4);
  assert.equal(await integrationClipInspection({enabled:true,assignment,cameraId:id,filePath,runId:id,mediaSha256:"b".repeat(64)}),null);
 }finally{await rm(dir,{recursive:true,force:true});}
});
