import test from "node:test";import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";import {tmpdir} from "node:os";import {join} from "node:path";import {execFileSync} from "node:child_process";
import {samplePdvSequence} from "../agent/src/integrations/sequence-sampler";
test("sequência PDV usa quadros reais relativos, IDs estáveis e tamanho limitado",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"pdv-sequence-test-"));try{
 const file=join(dir,"clip.mp4");execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","testsrc=size=64x64:rate=4:duration=2","-c:v","mpeg4","-output_ts_offset","5",file]);
 const a=await samplePdvSequence(file,4),b=await samplePdvSequence(file,4);
 assert.equal(a.frames.length,4);assert.equal(a.frames[0]?.offsetMs,0);assert.equal(a.frames[3]?.offsetMs,1750);assert.equal(a.coverageClaim,"sampled_not_complete");
 assert.deepEqual(a.frames.map(f=>f.evidenceId),b.frames.map(f=>f.evidenceId));assert.ok(a.maximumGapMs>=500);assert.ok(a.byteSize<=2500*1024);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test("caminhos privados não aparecem nos erros",async()=>{await assert.rejects(()=>samplePdvSequence("/missing/private.mp4"),/^Error: pdv_sequence_sampling_failed$/);});
