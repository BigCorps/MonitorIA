import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {createHash} from "node:crypto";
import {mkdtemp,lstat,open,writeFile,rm} from "node:fs/promises";
import {isAbsolute,basename,join} from "node:path";
import {tmpdir} from "node:os";
import {resolveFfmpeg} from "../ffmpeg.js";
import {resolveFfprobe} from "../discovery/binaries.js";
import {OriginalPacketObserver,originalPacketFilterArgs} from "./original-packet-observer.js";
const exec=promisify(execFile);
/** Copies one closed authorized TS before probing either its decoded PTS or
 * codec-copy identities. The caller must own/protect that original timeline
 * path. Neither child reads any arbitrary URL; no source CSV is consulted.
 * This is optional source-domain proof, NOT a camera UTC/calibration grant. */
export async function observeOriginalPacketSegment(observer:OriginalPacketObserver,runId:string,filePath:string){
 let directory:string|null=null;
 try{
  if(!isAbsolute(filePath)||!/^\d+-\d{6}\.ts$/.test(basename(filePath)))throw new Error();
  const info=await lstat(filePath);if(!info.isFile()||info.size<1||info.size>100*1024*1024)throw new Error();
  const file=await open(filePath,"r");let bytes:Buffer;
  try{const buffer=Buffer.alloc(info.size+1);let offset=0;
   while(offset<buffer.length){const result=await file.read(buffer,offset,buffer.length-offset,null);if(!result.bytesRead)break;offset+=result.bytesRead;}
   if(offset!==info.size)throw new Error();bytes=buffer.subarray(0,info.size);
  }finally{await file.close();}
  directory=await mkdtemp(join(tmpdir(),"monitoria-pdv-packet-"));const input=join(directory,"source.ts");await writeFile(input,bytes,{mode:0o600});
  const ffmpeg=await resolveFfmpeg(),ffprobe=await resolveFfprobe(),deadline=performance.now()+30000;
  const timeout=()=>{const remaining=Math.ceil(deadline-performance.now());if(remaining<1)throw new Error();return remaining;};
  const frames=await exec(ffprobe,["-v","error","-protocol_whitelist","file,pipe","-f","mpegts","-select_streams","v:0","-show_frames","-show_entries","frame=pts_time,best_effort_timestamp_time","-of","json",input],{timeout:timeout(),maxBuffer:4*1024*1024,windowsHide:true});
  if(frames.stderr.trim())throw new Error();
  const copied=await exec(ffmpeg,["-nostdin","-v","error","-copyts","-protocol_whitelist","file,pipe","-f","mpegts","-i",input,"-map","0:v:0","-an","-c:v","copy",...originalPacketFilterArgs(observer.identityMode),"-f","framehash","-hash","sha256","pipe:1"],{timeout:timeout(),maxBuffer:4*1024*1024,windowsHide:true});
  if(copied.stderr.trim())throw new Error();
  const reference=new OriginalPacketObserver(runId,observer.identityMode);const log=Buffer.from(copied.stdout);
  for(let offset=0;offset<log.length;offset+=65536)reference.push(log.subarray(offset,offset+65536));reference.finish();
  const observed=observer.verifyCanonicalSegment(reference,JSON.parse(frames.stdout),runId);
  return {...observed,mediaSha256:createHash("sha256").update(bytes).digest("hex"),mediaByteSize:bytes.length};
 }catch{throw new Error("pdv_original_packet_segment_unavailable");}
 finally{if(directory)await rm(directory,{recursive:true,force:true});}
}
