import {createHash} from "node:crypto";

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const sha=/^[a-f0-9]{64}$/;
const MAX_PACKETS=20000,MAX_LINE=2048,MAX_CHUNK=262144,MAX_CANDIDATES=128;
type Packet=Readonly<{ordinal:number;ptsMs:number;dtsMs:number;byteSize:number;sha256:string}>;
export type OriginalPacketIdentityMode="raw_packet"|"h264_vcl_annexb";
export type ObservedPacketFrames=Readonly<{
 version:1;runId:string;source:"observed_packet_identity";identityMode:OriginalPacketIdentityMode;observationDigest:string;
 firstPacketOrdinal:number;lastPacketOrdinal:number;remuxOffsetMs:number;
 frameSourcePtsMs:readonly number[];maximumSourceGapMs:number;
}>;
const invalid=()=>new Error("pdv_original_packet_observation_invalid");
const missing=()=>new Error("pdv_original_packet_identity_unavailable");
/** Append only to an explicitly enabled integration process. The caller must
 * create/drain fd3 and invalidate the observer on child close; this helper never
 * changes the existing input/decoder/segment args. Windows fd3 is a CI gate. */
export function originalPacketFilterArgs(mode:OriginalPacketIdentityMode):string[]{
 if(mode==="raw_packet")return [];
 if(mode==="h264_vcl_annexb")return ["-bsf:v","h264_mp4toannexb,filter_units=pass_types=1-5"];
 throw invalid();
}
export function originalPacketOutputArgs(enabled:boolean,mode:OriginalPacketIdentityMode="raw_packet"):string[]{
 return enabled?["-map","0:v:0","-an","-c:v","copy",...originalPacketFilterArgs(mode),"-f","framehash","-hash","sha256","pipe:3"]:[];
}
function number(text:string){if(!/^-?\d+$/.test(text))throw invalid();const value=Number(text);if(!Number.isSafeInteger(value)||Math.abs(value)>1e12)throw invalid();return value;}
function timestamp(value:unknown){if(typeof value!=="string"||! /^-?\d+(?:\.\d+)?$/.test(value))throw missing();const n=Number(value)*1000;if(!Number.isFinite(n)||Math.abs(n)>1e12)throw missing();return n;}

/** A bounded consumer of the additional codec-copy framehash output of the
 * SAME decoder process. It creates no process, RTSP connection or clock anchor.
 * A new observer/run UUID is required after restart. Invalid/truncated metadata
 * permanently poisons this observer; it cannot silently resume under that run.
 * The caller must feed only the private child-process channel, never a server
 * request, URL or camera-supplied text. No metadata is written to logs or disk.
 */
export class OriginalPacketObserver{
 private pending="";private packets:Packet[]=[];private head=0;private ordinal=0;
 private invalidated=false;private finished=false;private headerLines=0;
 private format=false;private version=false;private hash=false;private media=false;
 private codec:string|null=null;private timeBase:number|null=null;
 private lastDts=-Infinity;private seenPts=new Set<number>();
 constructor(readonly runId:string,readonly identityMode:OriginalPacketIdentityMode="raw_packet"){if(!uuid.test(runId))throw invalid();originalPacketFilterArgs(identityMode);}
 interrupt(){this.invalidated=true;this.pending="";this.packets=[];this.seenPts.clear();}
 push(chunk:Uint8Array){
  if(this.invalidated||this.finished||chunk.byteLength>MAX_CHUNK){this.interrupt();throw invalid();}
  try{
   for(const b of chunk)if(b>127||b===0)throw invalid();
   this.pending+=Buffer.from(chunk).toString("ascii");
   let end:number;
   while((end=this.pending.indexOf("\n"))>=0){const line=this.pending.slice(0,end).replace(/\r$/,"");this.pending=this.pending.slice(end+1);this.line(line);}
   if(this.pending.length>MAX_LINE)throw invalid();
  }catch{this.interrupt();throw invalid();}
 }
 finish(){if(this.invalidated||this.pending.length){this.interrupt();throw invalid();}this.finished=true;}
 private line(line:string){
  if(!line||line.length>MAX_LINE)throw invalid();
  if(line.startsWith("#")){
   if(this.ordinal||++this.headerLines>32)throw invalid();
   if(line==="#format: frame checksums"){if(this.format)throw invalid();this.format=true;}
   else if(line==="#version: 2"){if(this.version)throw invalid();this.version=true;}
   else if(line==="#hash: SHA256"){if(this.hash)throw invalid();this.hash=true;}
   else if(/^#tb 0: \d+\/\d+$/.test(line)){
    if(this.timeBase!==null)throw invalid();const [n,d]=line.slice(7).split("/").map(number);if(!n||!d||n<0||d<0||n>1e9||d>1e9)throw invalid();this.timeBase=n/d*1000;
   }else if(line==="#media_type 0: video"){if(this.media)throw invalid();this.media=true;}
   else if(/^#codec_id 0: (?:mpeg2video|mpeg4|h264)$/.test(line)){if(this.codec)throw invalid();this.codec=line.slice(13);if(this.identityMode==="h264_vcl_annexb"&&this.codec!=="h264")throw invalid();}
   else if(/^#(?:software: [\x20-\x7e]{1,120}|dimensions 0: \d+x\d+|sar 0: \d+\/\d+|stream#,.*)$/.test(line)){}
   else if(/^#extradata 0,\s*\d+,\s*[a-f0-9]{64}$/.test(line)){}
   else throw invalid();
   return;
  }
  if(!this.format||!this.version||!this.hash||!this.media||!this.codec||this.timeBase===null)throw invalid();
  const cells=line.split(",").map(c=>c.trim());if(cells.length<6||cells[0]!=="0"||!sha.test(cells[5]!))throw invalid();
  // FFmpeg may append S=count,size,checksum pairs for packet side data. Those
  // checksums are NOT the encoded packet checksum (which is always column 6).
  if(cells.length!==6){const count=/^S=(\d{1,2})$/.exec(cells[6]??"");const n=count?Number(count[1]):0;if(n<1||n>16||cells.length!==7+2*n)throw invalid();for(let i=0;i<n;i++){const size=number(cells[7+2*i]!);if(size<0||size>1048576||!sha.test(cells[8+2*i]!))throw invalid();}}
  const dts=number(cells[1]!),pts=number(cells[2]!),duration=number(cells[3]!),size=number(cells[4]!);
  const ptsMs=pts*this.timeBase,dtsMs=dts*this.timeBase;
  // Durations may be ZERO: they are not used to infer timestamps or coverage.
  if(duration<0||duration>1e9||size<1||size>16*1024*1024||!Number.isFinite(ptsMs)||!Number.isFinite(dtsMs)||Math.abs(ptsMs)>1e12||Math.abs(dtsMs)>1e12||dtsMs<=this.lastDts||Math.abs(ptsMs-dtsMs)>10000||this.seenPts.has(ptsMs))throw invalid();
  this.lastDts=dtsMs;this.seenPts.add(ptsMs);this.packets.push({ordinal:this.ordinal++,ptsMs,dtsMs,byteSize:size,sha256:cells[5]!});
  if(this.packets.length-this.head>MAX_PACKETS){this.seenPts.delete(this.packets[this.head]!.ptsMs);this.head++;}
  if(this.head>=MAX_PACKETS){this.packets=this.packets.slice(this.head);this.head=0;}
 }
 /** A whole closed segment must have one UNIQUE contiguous packet identity
  * match. Bitstream filters/remux changes, repeated static identities, missing
  * packets, nonuniform shifts, source gaps and decoded-frame loss fail closed.
  * Neither CSV boundaries, packet duration nor wall-clock time is consulted.
  */
 verifySegment(rawProbe:unknown,expectedRunId:string):ObservedPacketFrames{
  if(this.invalidated||expectedRunId!==this.runId||!this.codec)throw missing();
  const entries=(rawProbe as {packets_and_frames?:unknown})?.packets_and_frames;
  if(!Array.isArray(entries)||entries.length<4||entries.length>40000)throw missing();
  const local:{ptsMs:number;dtsMs:number;byteSize:number;sha256:string}[]=[],frames:number[]=[];
  for(const e of entries){
   if(!e||typeof e!=="object")throw missing();
   if(e.type==="packet"){
    const size=typeof e.size==="string"?Number(e.size):NaN,hash=typeof e.data_hash==="string"?e.data_hash:"";
    if(!Number.isSafeInteger(size)||size<1||size>16*1024*1024||!/^SHA256:[a-f0-9]{64}$/.test(hash))throw missing();
    local.push({ptsMs:timestamp(e.pts_time),dtsMs:timestamp(e.dts_time),byteSize:size,sha256:hash.slice(7)});
   }else if(e.type==="frame"){
    const pts=timestamp(e.pts_time);if(e.best_effort_timestamp_time!==undefined&&Math.abs(timestamp(e.best_effort_timestamp_time)-pts)>.002)throw missing();
    if(frames.length&&pts<=frames.at(-1)!)throw missing();frames.push(pts);
   }else throw missing();
  }
  return this.match(local,frames);
 }
 /** Both source and reference MUST use the identical, explicit lossless VCL
  * filter chain. It removes only non-VCL NALs; exact remaining bytes+size still
  * have to match. AVCC or any other unsupported representation fails closed.
  * Reference timestamps belong to the actual copied TS, not an MP4 estimate. */
 verifyCanonicalSegment(reference:OriginalPacketObserver,rawFrameProbe:unknown,expectedRunId:string):ObservedPacketFrames{
  if(this.invalidated||reference.invalidated||!reference.finished||expectedRunId!==this.runId||reference.runId!==this.runId||reference.identityMode!==this.identityMode||reference.codec!==this.codec)throw missing();
  const raw=rawFrameProbe as {frames?:unknown};if(!Array.isArray(raw.frames)||raw.frames.length>10000)throw missing();
  const frames=raw.frames.map(e=>{if(!e||typeof e!=="object")throw missing();const p=timestamp(e.pts_time);if(e.best_effort_timestamp_time!==undefined&&Math.abs(timestamp(e.best_effort_timestamp_time)-p)>.002)throw missing();return p;});
  if(frames.some((f,i)=>i>0&&f<=frames[i-1]!))throw missing();
  return this.match(reference.packets.slice(reference.head),frames);
 }
 private match(local:readonly {ptsMs:number;dtsMs:number;byteSize:number;sha256:string}[],frames:readonly number[]):ObservedPacketFrames{
  const localIndex=new Map(local.map((p,i)=>[p.ptsMs,i]));
  if(local.length<2||local.length>10000||frames.length!==local.length||localIndex.size!==local.length||frames.some(f=>!localIndex.has(f)))throw missing();
  const originals=this.packets.slice(this.head),first=local[0]!,matches:{start:number;offset:number}[]=[];let candidates=0;
  for(let i=0;i+local.length<=originals.length;i++){
   const p=originals[i]!;if(p.sha256!==first.sha256||p.byteSize!==first.byteSize)continue;
   if(++candidates>MAX_CANDIDATES)throw missing();
   const offset=p.ptsMs-first.ptsMs;
   if(local.every((value,j)=>{const source=originals[i+j]!;return value.sha256===source.sha256&&value.byteSize===source.byteSize&&Math.abs(source.ptsMs-value.ptsMs-offset)<.002&&Math.abs(source.dtsMs-value.dtsMs-offset)<.002;}))matches.push({start:i,offset});
   if(matches.length>1)throw missing();
  }
  if(matches.length!==1)throw missing();const match=matches[0]!,selected=originals.slice(match.start,match.start+local.length);
  const mapped=frames.map(pts=>selected[localIndex.get(pts)!]!.ptsMs);
  let maximumSourceGapMs=0;for(let i=1;i<mapped.length;i++){const gap=mapped[i]!-mapped[i-1]!;if(gap<=0||gap>500.002)throw missing();maximumSourceGapMs=Math.max(maximumSourceGapMs,Math.ceil(gap-.002));}
  const observationDigest=createHash("sha256").update(JSON.stringify({version:1,runId:this.runId,identityMode:this.identityMode,codec:this.codec,packets:selected})).digest("hex");
  return {version:1,runId:this.runId,source:"observed_packet_identity",identityMode:this.identityMode,observationDigest,firstPacketOrdinal:selected[0]!.ordinal,lastPacketOrdinal:selected.at(-1)!.ordinal,remuxOffsetMs:match.offset,frameSourcePtsMs:mapped,maximumSourceGapMs};
 }
}
