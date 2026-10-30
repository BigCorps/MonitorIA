import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {createHash} from "node:crypto";
import {mkdtemp,readFile,writeFile,rm,stat,open} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,isAbsolute,basename} from "node:path";
import {resolveFfprobe} from "../discovery/binaries.js";
import {resolveFfmpeg} from "../ffmpeg.js";
const exec=promisify(execFile),uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,sha=/^[a-f0-9]{64}$/;
const hash=(v:Buffer|string)=>createHash("sha256").update(v).digest("hex");
async function readClosedSegment(filePath:string,size:number){
 const file=await open(filePath,"r");
 try{const bytes=Buffer.alloc(size+1);let offset=0;
  while(offset<bytes.length){const result=await file.read(bytes,offset,bytes.length-offset,null);if(!result.bytesRead)break;offset+=result.bytesRead;}
  if(offset!==size)throw new Error("pdv_source_segment_changed");return bytes.subarray(0,size);
 }finally{await file.close();}
}
export type SourceSegment={filePath:string;segmentId:string;startPtsMs:number;endPtsMs:number};
export type PreparedSourceSequence={version:1;timingStatus:"candidate_unverified";runId:string;sourceManifestDigest:string;maximumSourceGapMs:number;frames:{evidenceId:string;sequence:number;offsetMs:number;sourcePtsMs:number;sha256:string;imageBase64:string;byteSize:number}[]};
/** Closed-segment CSV is metadata written by the same FFmpeg process. IDs must
 * match this run's generated prefix; no URI, arbitrary path or active TS file. */
export function parseSourceSegmentList(text:string,prefix:string,directory:string):SourceSegment[]{
 if(Buffer.byteLength(text)>131072||!/^\d+-$/i.test(prefix)||!isAbsolute(directory))throw new Error("pdv_source_list_invalid");
 const lines=text.trim().split(/\r?\n/);if(lines.length<1||lines.length>512)throw new Error("pdv_source_list_invalid");
 const seen=new Set<string>();let previous=-Infinity;
 return lines.map(line=>{const cells=line.split(","),name=cells[0]??"";
  if(cells.length!==3||!name.startsWith(prefix)||!/^\d+-\d{6}\.ts$/.test(name)||basename(name)!==name||seen.has(name)||!cells.slice(1).every(x=>/^-?\d+(?:\.\d{1,6})?$/.test(x)))throw new Error("pdv_source_list_invalid");
  const startPtsMs=Number(cells[1])*1000,endPtsMs=Number(cells[2])*1000;
  if(!Number.isFinite(startPtsMs)||!Number.isFinite(endPtsMs)||Math.abs(startPtsMs)>1e12||Math.abs(endPtsMs)>1e12||endPtsMs<=startPtsMs||endPtsMs<=previous)throw new Error("pdv_source_list_invalid");
  seen.add(name);previous=endPtsMs;return {filePath:join(directory,name),segmentId:name,startPtsMs,endPtsMs};
 });
}
/** FFmpeg segment.c records max(original packet PTS+duration) BEFORE resetting
 * timestamps. The TS muxer adds a uniform offset. Observe both maxima instead
 * of assuming CSV.start is the first decoded frame (false for a nonzero start).
 * Missing output packet duration, ambiguous PTS, decoder gaps or wrap fail closed.
 * Input duration may have been synthesized before muxing; CSV alone cannot
 * exclude that case. This translation is an UNVERIFIED candidate, not proof. */
export function sourceFrameTimes(raw:unknown,segment:SourceSegment):number[]{
 const entries=(raw as {packets_and_frames?:unknown})?.packets_and_frames;
 if(!Array.isArray(entries)||entries.length<4||entries.length>40000)throw new Error("pdv_source_probe_invalid");
 const packets=new Map<number,number>(),frames:number[]=[];
 for(const e of entries){
  if(!e||typeof e!=="object")throw new Error("pdv_source_probe_invalid");
  if(e.type==="packet"){
   const pts=typeof e.pts_time==="string"?Number(e.pts_time)*1000:NaN,duration=typeof e.duration_time==="string"?Number(e.duration_time)*1000:NaN;
   if(!Number.isFinite(pts)||Math.abs(pts)>1e12||!Number.isFinite(duration)||duration<=0||duration>500||packets.has(pts))throw new Error("pdv_source_probe_invalid");packets.set(pts,duration);
  }else if(e.type==="frame"){
   const pts=typeof e.best_effort_timestamp_time==="string"?Number(e.best_effort_timestamp_time)*1000:NaN;
   if(!Number.isFinite(pts)||frames.length&&pts<=frames.at(-1)!)throw new Error("pdv_source_probe_invalid");frames.push(pts);
  }
 }
 if(frames.length<2||packets.size!==frames.length||frames.some(p=>!packets.has(p)))throw new Error("pdv_source_probe_invalid");
 const localEnd=Math.max(...[...packets].map(([p,d])=>p+d)),offset=segment.endPtsMs-localEnd;
 const mapped=frames.map(p=>p+offset);
 if(mapped[0]!<segment.startPtsMs-2||mapped.at(-1)!>=segment.endPtsMs+2)throw new Error("pdv_source_probe_invalid");
 return mapped;
}
export function validatePreparedSourceSequence(raw:unknown):PreparedSourceSequence{
 const s=raw as PreparedSourceSequence;
 if(!s||Object.keys(s).sort().join(",")!=="frames,maximumSourceGapMs,runId,sourceManifestDigest,timingStatus,version"||s.version!==1||s.timingStatus!=="candidate_unverified"||!uuid.test(s.runId)||!sha.test(s.sourceManifestDigest)||!Number.isFinite(s.maximumSourceGapMs)||s.maximumSourceGapMs<=0||s.maximumSourceGapMs>500||!Array.isArray(s.frames)||s.frames.length<2||s.frames.length>64)throw new Error("pdv_source_sequence_invalid");
 let total=0,last=-Infinity;const ids=new Set<string>();const first=s.frames[0]!.sourcePtsMs;
 for(const [i,f] of s.frames.entries()){
  if(Object.keys(f).sort().join(",")!=="byteSize,evidenceId,imageBase64,offsetMs,sequence,sha256,sourcePtsMs"||!uuid.test(f.evidenceId)||ids.has(f.evidenceId)||f.sequence!==i||!Number.isFinite(f.sourcePtsMs)||Math.abs(f.sourcePtsMs)>1e12||f.sourcePtsMs<=last||f.offsetMs!==Math.round(f.sourcePtsMs-first)||!Number.isSafeInteger(f.byteSize)||f.byteSize<8||f.byteSize>262144||typeof f.imageBase64!=="string"||f.imageBase64.length>350000||!sha.test(f.sha256))throw new Error("pdv_source_sequence_invalid");
  const bytes=Buffer.from(f.imageBase64,"base64");total+=bytes.length;
  if(bytes.length!==f.byteSize||bytes.toString("base64")!==f.imageBase64||bytes[0]!==255||bytes[1]!==216||bytes[2]!==255||bytes.at(-2)!==255||bytes.at(-1)!==217||hash(bytes)!==f.sha256||total>2500*1024)throw new Error("pdv_source_sequence_invalid");ids.add(f.evidenceId);last=f.sourcePtsMs;
 }
 if(last-first<=0||last-first>310000)throw new Error("pdv_source_sequence_invalid");return s;
}
/** Samples original closed TS files directly. No remux/transcode-to-MP4 timing
 * assumption. Every JPEG is tied to a probed source frame and immutable TS hash.
 * This emits candidate media PTS only. A separate original-packet observation
 * must validate the mapping before any run calibration can authorize UTC. */
export async function samplePdvSourceSequence(runId:string,segments:readonly SourceSegment[],maxFrames=64):Promise<PreparedSourceSequence>{
 if(!uuid.test(runId)||segments.length<1||segments.length>80||!Number.isInteger(maxFrames)||maxFrames<2||maxFrames>64)throw new Error("pdv_source_sampling_failed");
 const dir=await mkdtemp(join(tmpdir(),"monitoria-pdv-source-"));const deadline=Date.now()+30000;let stage="input";
 const timeout=()=>{const left=deadline-Date.now();if(left<1)throw new Error();return left;};
 try{
  const ffprobe=await resolveFfprobe(),ffmpeg=await resolveFfmpeg();let total=0;const all:{segmentIndex:number;frameIndex:number;sourcePtsMs:number}[]=[],manifest:{segmentId:string;sha256:string;startPtsMs:number;endPtsMs:number}[]=[];
  for(const [segmentIndex,s] of segments.entries()){
   if(!isAbsolute(s.filePath)||basename(s.filePath)!==s.segmentId||!/^\d+-\d{6}\.ts$/.test(s.segmentId)||!Number.isFinite(s.startPtsMs)||!Number.isFinite(s.endPtsMs)||s.endPtsMs<=s.startPtsMs)throw new Error();const info=await stat(s.filePath);if(!info.isFile()||info.size<1||(total+=info.size)>100*1024*1024)throw new Error();
   const bytes=await readClosedSegment(s.filePath,info.size);if(bytes.length!==info.size)throw new Error();const input=join(dir,`${segmentIndex}.ts`);await writeFile(input,bytes,{mode:0o600});
   stage="probe";const probe=await exec(ffprobe,["-v","error","-protocol_whitelist","file,pipe","-f","mpegts","-select_streams","v:0","-show_packets","-show_frames","-show_entries","packet=pts_time,duration_time:frame=best_effort_timestamp_time","-of","json",input],{timeout:timeout(),maxBuffer:4*1024*1024,windowsHide:true});if(probe.stderr.trim())throw new Error();
   stage="mapping";const times=sourceFrameTimes(JSON.parse(probe.stdout),s);manifest.push({segmentId:s.segmentId,sha256:hash(bytes),startPtsMs:s.startPtsMs,endPtsMs:s.endPtsMs});
   times.forEach((sourcePtsMs,frameIndex)=>all.push({segmentIndex,frameIndex,sourcePtsMs}));if(all.length>20000)throw new Error();
  }
  stage="continuity";let maximumSourceGapMs=0;for(let i=1;i<all.length;i++){const gap=all[i]!.sourcePtsMs-all[i-1]!.sourcePtsMs;if(gap<=0||gap>500.001)throw new Error();maximumSourceGapMs=Math.max(maximumSourceGapMs,Math.ceil(gap-0.001));}
  if(all.length<2||all.at(-1)!.sourcePtsMs-all[0]!.sourcePtsMs>310000)throw new Error();
  const sourceManifestDigest=hash(JSON.stringify({version:1,runId,segments:manifest})),n=Math.min(maxFrames,all.length),chosen=Array.from({length:n},(_,i)=>all[Math.round(i*(all.length-1)/(n-1))]!);
  const jpegs=new Map<number,Buffer>();
  for(const [segmentIndex] of segments.entries()){
   const picks=chosen.map((f,i)=>({...f,index:i})).filter(f=>f.segmentIndex===segmentIndex);if(!picks.length)continue;
   stage="jpeg";const result=await exec(ffmpeg,["-nostdin","-v","error","-protocol_whitelist","file,pipe","-f","mpegts","-i",join(dir,`${segmentIndex}.ts`),"-vf",`select=${picks.map(p=>`eq(n\\,${p.frameIndex})`).join("+")},scale=640:640:force_original_aspect_ratio=decrease`,"-fps_mode","passthrough","-frames:v",String(picks.length),"-q:v","5",join(dir,`${segmentIndex}-%04d.jpg`)],{timeout:timeout(),maxBuffer:131072,windowsHide:true});if(result.stderr.trim())throw new Error();
   for(const [j,pick] of picks.entries())jpegs.set(pick.index,await readFile(join(dir,`${segmentIndex}-${String(j+1).padStart(4,"0")}.jpg`)));
  }
  const first=chosen[0]!.sourcePtsMs;
  stage="validation";return validatePreparedSourceSequence({version:1,timingStatus:"candidate_unverified",runId,sourceManifestDigest,maximumSourceGapMs,frames:chosen.map((f,i)=>{const bytes=jpegs.get(i)!;const digest=hash(`${sourceManifestDigest}:${f.segmentIndex}:${f.frameIndex}`);return {evidenceId:`${digest.slice(0,8)}-${digest.slice(8,12)}-5${digest.slice(13,16)}-a${digest.slice(17,20)}-${digest.slice(20,32)}`,sequence:i,offsetMs:Math.round(f.sourcePtsMs-first),sourcePtsMs:f.sourcePtsMs,sha256:hash(bytes),imageBase64:bytes.toString("base64"),byteSize:bytes.length};})});
 }catch{throw new Error("pdv_source_sampling_failed",{cause:stage});}finally{await rm(dir,{recursive:true,force:true});}
}
