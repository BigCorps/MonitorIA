import test from "node:test";import assert from "node:assert/strict";
import {mkdtemp,rm,readFile} from "node:fs/promises";import {tmpdir} from "node:os";import {join} from "node:path";import {execFileSync} from "node:child_process";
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

test("PDV high-detail sequence adapts JPEG compression while preserving MP4 and temporal ordering",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"pdv-sequence-budget-"));
 try{
  const file=join(dir,"clip.mp4");
  execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i",
    "testsrc2=size=640x360:rate=12:duration=6","-vf","noise=alls=40:allf=t+u",
    "-c:v","mpeg4","-q:v","5",file],{timeout:60000});
  const before=await readFile(file);
  const result=await samplePdvSequence(file,64);
  assert.equal(result.frames.length,64);
  assert.ok(result.byteSize<=2500*1024);
  assert.ok(result.frames.every(f=>f.byteSize<=256*1024));
  assert.ok(result.sourceMaximumGapMs>0&&result.sourceMaximumGapMs<500);
  assert.ok(result.maximumGapMs>=result.sourceMaximumGapMs);
  assert.deepEqual(result.frames.map(f=>f.sequence),Array.from({length:64},(_,i)=>i));
  assert.ok(result.frames.every((f,i)=>i===0||f.offsetMs>result.frames[i-1]!.offsetMs));
  assert.equal(result.coverageClaim,"sampled_not_complete");
  assert.deepEqual(await readFile(file),before);
 }finally{await rm(dir,{recursive:true,force:true});}
});
