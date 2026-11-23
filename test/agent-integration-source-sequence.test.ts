import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {parseSourceSegmentList,sourceFrameTimes,samplePdvSourceSequence,validatePreparedSourceSequence} from "../agent/src/integrations/source-sequence";
const run="00000000-0000-4000-8000-000000000001";
test("SYNTHETIC original TS sampling preserves nonzero run PTS across reset segments and B frames",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"pdv-source-test-"));
 try{
  const csv=join(dir,"segments.csv");
  // MPEG-2 on the installed FFmpeg normalizes 10 fps to 25 fps. Use a
  // native MPEG-2 frame rate so the fixture's endpoint is deterministic.
  execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","testsrc=size=64x64:rate=25:duration=4","-vf","setpts=PTS+5/TB","-copyts","-c:v","mpeg2video","-g","25","-bf","2","-flags","+cgop","-sc_threshold","1000000000","-f","segment","-segment_time","1","-segment_list",csv,"-segment_list_type","csv","-reset_timestamps","1",join(dir,"123-%06d.ts")]);
  const segments=parseSourceSegmentList(await readFile(csv,"utf8"),"123-",dir);
  const first=sourceFrameTimes(JSON.parse(execFileSync("ffprobe",["-v","error","-select_streams","v:0","-show_packets","-show_frames","-show_entries","packet=pts_time,duration_time:frame=best_effort_timestamp_time","-of","json",segments[0]!.filePath],{encoding:"utf8"})),segments[0]!);
  assert.ok(Math.abs(first[0]!-5000)<2);
  for(const [i,s] of segments.entries())assert.doesNotThrow(()=>sourceFrameTimes(JSON.parse(execFileSync("ffprobe",["-v","error","-select_streams","v:0","-show_packets","-show_frames","-show_entries","packet=pts_time,duration_time:frame=best_effort_timestamp_time","-of","json",s.filePath],{encoding:"utf8"})),s),`segment ${i}`);
  const a=await samplePdvSourceSequence(run,segments,12),b=await samplePdvSourceSequence(run,segments,12);
  assert.equal(a.frames.length,12);assert.equal(a.frames[0]!.offsetMs,0);
  assert.equal(a.timingStatus,"candidate_unverified");
  assert.ok(Math.abs(a.frames[0]!.sourcePtsMs-5000)<2);assert.ok(Math.abs(a.frames.at(-1)!.sourcePtsMs-8960)<2);
  assert.ok(a.maximumSourceGapMs<=101);assert.deepEqual(a,b);
  assert.throws(()=>validatePreparedSourceSequence({...a,frames:a.frames.map((f,i)=>i?f:{...f,sha256:"f".repeat(64)})}));
 }finally{await rm(dir,{recursive:true,force:true});}
});
test("source metadata refuses missing durations, paths, gaps and unsafe errors",async()=>{
 assert.throws(()=>parseSourceSegmentList("../secret.ts,0,1","123-","/tmp"));
 assert.throws(()=>sourceFrameTimes({packets_and_frames:[{type:"packet",pts_time:"1",duration_time:"0"},{type:"frame",best_effort_timestamp_time:"1"},{type:"packet",pts_time:"2",duration_time:".1"},{type:"frame",best_effort_timestamp_time:"2"}]},{filePath:"/tmp/123-000000.ts",segmentId:"123-000000.ts",startPtsMs:0,endPtsMs:2000}));
 await assert.rejects(()=>samplePdvSourceSequence(run,[{filePath:"/missing/private/123-000000.ts",segmentId:"123-000000.ts",startPtsMs:0,endPtsMs:1000}]),/^Error: pdv_source_sampling_failed$/);
});
test("SYNTHETIC open GOP dependencies and a real source timestamp gap never produce timing proof",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"pdv-source-negative-"));
 try{
  for(const [index,filter,closed] of [[0,"setpts=PTS+5/TB",false],[1,"setpts=PTS+5/TB+if(gte(N\\,20)\\,1/TB\\,0)",true]] as const){
   const prefix=`${200+index}-`,csv=join(dir,`${index}.csv`);
   execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","testsrc=size=64x64:rate=10:duration=4","-vf",filter,"-copyts","-fps_mode","passthrough","-c:v","mpeg2video","-g","10","-bf","2",...(closed?["-flags","+cgop","-sc_threshold","1000000000"]:[]),"-f","segment","-segment_time","1","-segment_list",csv,"-segment_list_type","csv","-reset_timestamps","1",join(dir,`${prefix}%06d.ts`)]);
   const segments=parseSourceSegmentList(await readFile(csv,"utf8"),prefix,dir);
   await assert.rejects(()=>samplePdvSourceSequence(run,segments,12),/^Error: pdv_source_sampling_failed$/);
  }
 }finally{await rm(dir,{recursive:true,force:true});}
});
