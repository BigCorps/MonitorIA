import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {inspectCalibratedMedia} from "../agent/src/integrations/capture-recorder.js";
const id="00000000-0000-4000-8000-000000000001";
async function fixture(rate:number,callback:(file:string,hash:string)=>Promise<void>){
 const dir=await mkdtemp(join(tmpdir(),"native-timing-test-"));try{
 const file=join(dir,"clip.mp4");execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i",`testsrc=size=64x64:rate=${rate}:duration=2`,"-c:v","mpeg4","-output_ts_offset","5",file]);
 await callback(file,createHash("sha256").update(await readFile(file)).digest("hex"));
 }finally{await rm(dir,{recursive:true,force:true});}
}
const anchor=(hash:string)=>({mediaSha256:hash,framePtsMs:5000,measuredUtc:"2026-10-28T12:00:00Z",measurementUncertaintyMs:10,maxDriftPpm:100,calibrationId:id,validUntilUtc:"2026-10-28T13:00:00Z"});
test("actual MP4 PTS plus same-media measured anchor preserves nonzero PTS",async()=>fixture(4,async(file,hash)=>{
 const result=await inspectCalibratedMedia({filePath:file,runId:id,anchor:anchor(hash),maxUncertaintyMs:100,maxMappingGapMs:300});
 assert.equal(result.frameCount,8);assert.equal(result.firstPtsMs,5000);assert.equal(result.assessment.status,"timed");
 if(result.assessment.status==="timed"){assert.equal(result.assessment.startedAt,"2026-10-28T12:00:00.000Z");assert.equal(result.assessment.endedAt,"2026-10-28T12:00:01.750Z");}
}));
test("missing or substituted anchor cannot certify absolute time",async()=>fixture(4,async(file)=>{
 const result=await inspectCalibratedMedia({filePath:file,runId:id,anchor:null,maxUncertaintyMs:100,maxMappingGapMs:300});
 assert.deepEqual(result.assessment,{status:"inconclusive",reason:"missing_anchor"});
 await assert.rejects(()=>inspectCalibratedMedia({filePath:file,runId:id,anchor:anchor("a".repeat(64)),maxUncertaintyMs:100,maxMappingGapMs:300}),/anchor_mismatch/);
}));
test("real frame gaps exceed temporal sampling requirement",async()=>fixture(1,async(file,hash)=>{
 const result=await inspectCalibratedMedia({filePath:file,runId:id,anchor:anchor(hash),maxUncertaintyMs:100,maxMappingGapMs:300});
 assert.deepEqual(result.assessment,{status:"inconclusive",reason:"gap"});
}));
test("unavailable private files return safe error without paths",async()=>{
 await assert.rejects(()=>inspectCalibratedMedia({filePath:"/private/secret-camera/nonexistent.mp4",runId:id,anchor:null,maxUncertaintyMs:100,maxMappingGapMs:300}),error=>error instanceof Error&&error.message==="integration_media_unavailable");
});
