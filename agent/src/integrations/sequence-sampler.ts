import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdtemp,mkdir,readFile,writeFile,rm,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,isAbsolute} from "node:path";
import {createHash} from "node:crypto";
import {resolveFfprobe} from "../discovery/binaries.js";
import {resolveFfmpeg} from "../ffmpeg.js";
const exec=promisify(execFile);
/** PDV-specific relative sequence sampler; no absolute timing claim or AI call. */
export async function samplePdvSequence(filePath:string,maxFrames=64){
 if(!isAbsolute(filePath)||!Number.isInteger(maxFrames)||maxFrames<2||maxFrames>64)throw new Error("pdv_sequence_input_invalid");
 let dir:string|undefined;
 try{
  const info=await stat(filePath);if(!info.isFile()||info.size<=0||info.size>100*1024*1024)throw new Error();
  const media=await readFile(filePath);if(media.length>100*1024*1024)throw new Error();
  const mediaSha256=createHash("sha256").update(media).digest("hex");
  dir=await mkdtemp(join(tmpdir(),"monitoria-pdv-sequence-"));
  const input=join(dir,"input.mp4");await writeFile(input,media,{mode:0o600});
  const ffprobe=await resolveFfprobe();
  const probe=await exec(ffprobe,["-v","error","-protocol_whitelist","file,pipe","-select_streams","v:0","-show_entries","format=duration,format_name:frame=best_effort_timestamp_time","-of","json",input],{timeout:30000,maxBuffer:4*1024*1024,windowsHide:true});
  const value=JSON.parse(probe.stdout) as {format?:{duration?:string;format_name?:string};frames?:{best_effort_timestamp_time?:string}[]};
  if(!value.format?.format_name?.split(",").includes("mp4")||!Number.isFinite(Number(value.format.duration))||Number(value.format.duration)<=0||Number(value.format.duration)>310||!Array.isArray(value.frames)||value.frames.length<2||value.frames.length>20000)throw new Error();
  const pts=value.frames.map(f=>typeof f.best_effort_timestamp_time==="string"&&f.best_effort_timestamp_time.trim()?Number(f.best_effort_timestamp_time)*1000:NaN);
  if(pts.some((p,i)=>!Number.isFinite(p)||(i>0&&p<=pts[i-1]!)))throw new Error();
  // Preserve the existing 640px/q5 quality whenever it fits. Only when the
  // private 2,500 KiB ingress budget is exceeded, retry deterministic, bounded
  // encodings. Never change the original MP4 or claim complete purchase coverage.
  const ffmpeg=await resolveFfmpeg(),totalBudget=2500*1024,frameBudget=256*1024;
  const presets=[
   {count:maxFrames,width:640,quality:5},
   {count:maxFrames,width:640,quality:9},
   {count:maxFrames,width:512,quality:14},
   {count:Math.min(maxFrames,48),width:448,quality:18},
   {count:Math.min(maxFrames,32),width:384,quality:22},
   {count:Math.min(maxFrames,16),width:320,quality:28},
  ] as const;
  let sourceMaximumGapMs=0;
  for(let i=1;i<pts.length;i++)sourceMaximumGapMs=Math.max(sourceMaximumGapMs,Math.ceil(pts[i]!-pts[i-1]!));
  for(const [attempt,preset] of presets.entries()){
   const n=Math.min(preset.count,pts.length);
   const indices=Array.from({length:n},(_,i)=>Math.round(i*(pts.length-1)/(n-1)));
   const outputDir=join(dir,"jpeg-"+attempt);
   await mkdir(outputDir);
   const filter="select="+indices.map(i=>"eq(n\\,"+i+")").join("+")+
     ",scale="+preset.width+":"+preset.width+":force_original_aspect_ratio=decrease";
   await exec(ffmpeg,["-nostdin","-v","error","-protocol_whitelist","file,pipe","-i",input,
     "-vf",filter,"-fps_mode","passthrough","-frames:v",String(n),"-q:v",String(preset.quality),
     join(outputDir,"%04d.jpg")],{timeout:60000,maxBuffer:128*1024,windowsHide:true});
   let bytes=0,overBudget=false;
   const frames=[];
   for(let i=0;i<n;i++){
    const jpeg=await readFile(join(outputDir,String(i+1).padStart(4,"0")+".jpg"));
    bytes+=jpeg.length;
    if(jpeg.length>frameBudget||bytes>totalBudget){overBudget=true;break;}
    const digest=createHash("sha256").update(mediaSha256+":"+indices[i]).digest("hex");
    const evidenceId=digest.slice(0,8)+"-"+digest.slice(8,12)+"-5"+digest.slice(13,16)+"-a"+digest.slice(17,20)+"-"+digest.slice(20,32);
    frames.push({evidenceId,sequence:i,offsetMs:Math.round(pts[indices[i]!]!-pts[0]!),imageBase64:jpeg.toString("base64"),byteSize:jpeg.length});
   }
   if(overBudget)continue;
   let maximumGapMs=0;
   for(let i=1;i<frames.length;i++)maximumGapMs=Math.max(maximumGapMs,frames[i]!.offsetMs-frames[i-1]!.offsetMs);
   return {mediaSha256,frames,maximumGapMs,sourceMaximumGapMs,byteSize:bytes,coverageClaim:"sampled_not_complete" as const};
  }
  throw new Error("pdv_image_budget_exhausted");
 }catch{throw new Error("pdv_sequence_sampling_failed");}
 finally{if(dir)await rm(dir,{recursive:true,force:true});}
}
