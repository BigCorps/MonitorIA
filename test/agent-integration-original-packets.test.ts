import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync,spawn} from "node:child_process";
import {mkdtemp,rm,readdir,readFile,writeFile,mkdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import type {Readable} from "node:stream";
import {OriginalPacketObserver,originalPacketOutputArgs,type OriginalPacketIdentityMode} from "../agent/src/integrations/original-packet-observer";
import {observeOriginalPacketSegment} from "../agent/src/integrations/original-packet-segment";
import {createHash} from "node:crypto";
const run="00000000-0000-4000-8000-000000000001";
async function fixture(dir:string,gap=false){
 const source=join(dir,"source.mkv");
 execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","testsrc=size=64x64:rate=10:duration=4","-vf",gap?"setpts=PTS+5/TB+if(gte(N\\,20)\\,1/TB\\,0)":"setpts=PTS+5/TB","-copyts","-fps_mode","passthrough","-c:v","mpeg2video","-g","10","-bf","2","-flags","+cgop","-sc_threshold","1000000000",source]);
 return observeCopy(source,dir,"raw_packet",gap);
}
async function observeCopy(source:string,dir:string,mode:OriginalPacketIdentityMode="raw_packet",gap=false){
 const observer=new OriginalPacketObserver(run,mode);let log="";
 await new Promise<void>((resolve,reject)=>{
  // Exactly ONE input and one copy process: metadata has a separate private
  // pipe; no second camera connection or image decoder is introduced.
  const child=spawn("ffmpeg",["-nostdin","-v","error","-copyts","-i",source,"-map","0:v:0","-an","-c:v","copy","-f","segment","-segment_time",gap?"10":"1","-reset_timestamps","1",join(dir,"123-%06d.ts"),...originalPacketOutputArgs(true,mode)],{stdio:["ignore","ignore","pipe","pipe"],windowsHide:true});
  const timer=setTimeout(()=>{child.kill("SIGKILL");reject(new Error("synthetic_packet_observation_timeout"));},10000);
  (child.stdio[3] as Readable).on("data",(chunk:Buffer)=>{try{observer.push(chunk);log+=chunk.toString("ascii");if(log.length>1048576)throw new Error();}catch{child.kill("SIGKILL");reject(new Error("synthetic_packet_observation_failed"));}});
  child.on("error",()=>{clearTimeout(timer);reject(new Error("synthetic_packet_observation_failed"));});
  child.on("close",code=>{clearTimeout(timer);if(code!==0)reject(new Error("synthetic_packet_observation_failed"));else{try{observer.finish();resolve();}catch(error){reject(error);}}});
 });
 const files=(await readdir(dir)).filter(n=>/^123-\d{6}\.ts$/.test(n)).sort();
 const probes=files.map(file=>JSON.parse(execFileSync("ffprobe",["-v","error","-protocol_whitelist","file,pipe","-f","mpegts","-select_streams","v:0","-show_packets","-show_frames","-show_data_hash","sha256","-show_entries","packet=pts_time,dts_time,size,data_hash:frame=pts_time,best_effort_timestamp_time","-of","json",join(dir,file)],{encoding:"utf8"})));
 return {observer,log,probes};
}
test("SYNTHETIC same-input original packet pipe proves TS frame PTS through nonzero start, segment resets and B frames",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"pdv-packet-proof-"));try{
  const {observer,log,probes}=await fixture(dir);const result=probes.map(p=>observer.verifySegment(p,run));
  const times=result.flatMap(r=>r.frameSourcePtsMs);assert.equal(times.length,40);assert.equal(times[0],5000);assert.equal(times.at(-1),8900);
  assert.ok(result.every(r=>r.source==="observed_packet_identity"&&r.maximumSourceGapMs<=101&&r.observationDigest.length===64));
  assert.deepEqual(observer.verifySegment(probes[0],run),result[0]);
  // Missing source durations need not be guessed: identities and original
  // PTS/DTS are the evidence. The zero-duration log produces identical times.
  const noDuration=log.split("\n").map(line=>line.startsWith("0,")?line.split(",").map((c,i)=>i===3?" 0":c).join(","):line).join("\n");
  const zero=new OriginalPacketObserver(run);zero.push(Buffer.from(noDuration));zero.finish();
  assert.deepEqual(zero.verifySegment(probes[0],run).frameSourcePtsMs,result[0]!.frameSourcePtsMs);
  assert.throws(()=>observer.verifySegment(probes[0],"00000000-0000-4000-8000-000000000099"));
  const changed=structuredClone(probes[0]);changed.packets_and_frames.find((p:any)=>p.type==="packet").data_hash="SHA256:"+"f".repeat(64);assert.throws(()=>observer.verifySegment(changed,run));
  const wrongShift=structuredClone(probes[0]);wrongShift.packets_and_frames.find((p:any)=>p.type==="packet").dts_time="99.000000";assert.throws(()=>observer.verifySegment(wrongShift,run));
  const dropped=structuredClone(probes[0]);dropped.packets_and_frames.splice(dropped.packets_and_frames.findIndex((p:any)=>p.type==="frame"),1);assert.throws(()=>observer.verifySegment(dropped,run));
 }finally{await rm(dir,{recursive:true,force:true});}
});
test("SYNTHETIC original source gap is rejected without consulting CSV duration",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"pdv-packet-gap-"));try{const {observer,probes}=await fixture(dir,true);assert.equal(probes.length,1);assert.throws(()=>observer.verifySegment(probes[0],run));}finally{await rm(dir,{recursive:true,force:true});}
});
test("invalid or truncated packet channel is permanently untrusted and cannot cross run restart",()=>{
 const observer=new OriginalPacketObserver(run);assert.throws(()=>observer.push(Buffer.from("#tb 0: 1/1000\nhttp://private/camera\n")));
 assert.throws(()=>observer.push(Buffer.from("#format: frame checksums\n")));
 const truncated=new OriginalPacketObserver(run);truncated.push(Buffer.from("#format: frame checksums"));assert.throws(()=>truncated.finish());
 const huge=new OriginalPacketObserver(run);assert.throws(()=>huge.push(Buffer.alloc(262145,32)));
 const restarted=new OriginalPacketObserver(run);restarted.interrupt();assert.throws(()=>restarted.verifySegment({},run));
 assert.deepEqual(originalPacketOutputArgs(false),[]);assert.equal(originalPacketOutputArgs(true).filter(v=>v==="pipe:3").length,1);assert.ok(!originalPacketOutputArgs(true).includes("-i"));
});
const header="#format: frame checksums\n#version: 2\n#hash: SHA256\n#tb 0: 1/1000\n#media_type 0: video\n#codec_id 0: mpeg2video\n";
function probePair(first:number,hashes:string[]){return {packets_and_frames:hashes.flatMap((hash,i)=>[{type:"packet",pts_time:((first+i*100)/1000).toFixed(6),dts_time:((first+i*100)/1000).toFixed(6),size:"100",data_hash:`SHA256:${hash}`},{type:"frame",pts_time:((first+i*100)/1000).toFixed(6)}])};}
test("repeated static packet identities never select an arbitrary source time",()=>{
 const observer=new OriginalPacketObserver(run),a="a".repeat(64),b="b".repeat(64);
 observer.push(Buffer.from(header+[a,b,a,b].map((hash,i)=>`0, ${i*100}, ${i*100}, 0, 100, ${hash}\n`).join("")));observer.finish();
 assert.throws(()=>observer.verifySegment(probePair(1400,[a,b]),run));
});
test("packet observation evicts old entries instead of growing for an entire camera run",()=>{
 const observer=new OriginalPacketObserver(run);observer.push(Buffer.from(header));
 for(let start=0;start<20002;start+=500){const lines=[];for(let i=start;i<Math.min(20002,start+500);i++)lines.push(`0, ${i*100}, ${i*100}, 0, 100, ${i.toString(16).padStart(64,"0")}\n`);observer.push(Buffer.from(lines.join("")));}
 observer.finish();assert.throws(()=>observer.verifySegment(probePair(1400,["0".repeat(64),"1".padStart(64,"0")]),run));
 const result=observer.verifySegment(probePair(1400,[20000,20001].map(i=>i.toString(16).padStart(64,"0"))),run);
 assert.equal(result.firstPacketOrdinal,20000);assert.deepEqual(result.frameSourcePtsMs,[2000000,2000100]);
});
test("SYNTHETIC H264 exact VCL packet identity survives Annex-B and AVCC framing from one source input",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"pdv-h264-packet-proof-"));try{
  const fixture=JSON.parse(await readFile(new URL("./fixtures/pdv/synthetic-h264-annexb.json",import.meta.url),"utf8")),bytes=Buffer.from(fixture.base64,"base64");
  assert.equal(createHash("sha256").update(bytes).digest("hex"),fixture.sha256);
  const source=join(dir,"fixture.ts");await writeFile(source,bytes);
  const captured=await observeCopy(source,dir,"h264_vcl_annexb");
  const files=(await readdir(dir)).filter(n=>/^123-\d{6}\.ts$/.test(n)).sort();
  const results=[];for(const file of files)results.push(await observeOriginalPacketSegment(captured.observer,run,join(dir,file)));
  const expected=JSON.parse(execFileSync("ffprobe",["-v","error","-select_streams","v:0","-show_frames","-show_entries","frame=pts_time","-of","json",source],{encoding:"utf8"})).frames.map((f:any)=>Number(f.pts_time)*1000);
  assert.deepEqual(results.flatMap(r=>r.frameSourcePtsMs),expected);assert.ok(results.every(r=>r.identityMode==="h264_vcl_annexb"&&r.mediaSha256.length===64));
  // The trailing side-data checksum must never be mistaken for the VCL hash.
  const poisonedLog=captured.log.split("\n").map((line,i,all)=>{if(!line.startsWith("0,")||all.slice(0,i).some(l=>l.startsWith("0,")))return line;const fields=line.split(",");assert.match(fields[6]!.trim(),/^S=/);fields[5]=fields[8]!;return fields.join(",");}).join("\n");
  const wrongIdentity=new OriginalPacketObserver(run,"h264_vcl_annexb");wrongIdentity.push(Buffer.from(poisonedLog));wrongIdentity.finish();
  await assert.rejects(()=>observeOriginalPacketSegment(wrongIdentity,run,join(dir,files[0]!)),/^Error: pdv_original_packet_segment_unavailable$/);
  const avcc=join(dir,"avcc");await mkdir(avcc);const converted=join(avcc,"source.mkv");
  execFileSync("ffmpeg",["-nostdin","-v","error","-copyts","-i",source,"-map","0:v:0","-c:v","copy",converted]);
  const convertedCapture=await observeCopy(converted,avcc,"h264_vcl_annexb"),convertedFiles=(await readdir(avcc)).filter(n=>/^123-\d{6}\.ts$/.test(n)).sort();
  const convertedResults=[];for(const file of convertedFiles)convertedResults.push(await observeOriginalPacketSegment(convertedCapture.observer,run,join(avcc,file)));
  const convertedExpected=JSON.parse(execFileSync("ffprobe",["-v","error","-select_streams","v:0","-show_frames","-show_entries","frame=pts_time","-of","json",converted],{encoding:"utf8"})).frames.map((f:any)=>Number(f.pts_time)*1000);
  assert.deepEqual(convertedResults.flatMap(r=>r.frameSourcePtsMs),convertedExpected);
  await assert.rejects(()=>observeOriginalPacketSegment(captured.observer,run,"/missing/private.ts"),/^Error: pdv_original_packet_segment_unavailable$/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
