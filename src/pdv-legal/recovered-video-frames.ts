import {createHash} from "node:crypto";
import {execFile} from "node:child_process";
import {mkdtemp,readFile,writeFile,readdir,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {promisify} from "node:util";
import {gunzipSync} from "node:zlib";
import sharp from "sharp";
import {selectAdaptiveVideoIndices} from "./adaptive-video-selection";
import type {AttendedBounds} from "./attended-context";

const exec=promisify(execFile);
const sha=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
const compressedSha="bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa";
const executableSha="e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99";
export type RecoveredVideoFrame=Readonly<{offsetMs:number;bytes:Buffer}>;

/** Use actual decoded frames, not a synthetic cover or frames borrowed from
 * another sale. Source timing is explicitly unverified, as on Android.
 * All input and output stays in private temporary storage; no shell/network. */
export async function extractRecoveredVideoFrames(video:Buffer,actualSeconds:number,requestedMs:number,maxFrames=24,adaptiveBounds?:AttendedBounds,priorityOffsetsMs:readonly number[]=[],pairedMotion=false,checkoutReview=false):Promise<RecoveredVideoFrame[]>{
 if(!Number.isInteger(maxFrames)||maxFrames<4||maxFrames>64)throw Error("pdv_recovery_frame_limit");
 if(video.length<10000||video.length>100*1024*1024||!Number.isFinite(actualSeconds)||actualSeconds<=0||actualSeconds>200||!Number.isInteger(requestedMs)||requestedMs<1000||requestedMs>180000)throw Error("pdv_recovery_video_bounds");
 const root=await mkdtemp(join(tmpdir(),"monitoria-pdv-"));
 try{
  const compressed=await readFile(resolve("runtime-assets/pdv/ffmpeg.gz"));
  if(compressed.length>40*1024*1024||sha(compressed)!==compressedSha)throw Error("pdv_recovery_decoder_integrity");
  const binary=gunzipSync(compressed,{maxOutputLength:85*1024*1024});
  if(sha(binary)!==executableSha)throw Error("pdv_recovery_decoder_integrity");
  const exe=join(root,"ffmpeg"),input=join(root,"input.mp4");
  await writeFile(exe,binary,{mode:0o700});await writeFile(input,video,{mode:0o600});
  // Keep the same effective AI ceiling (24 frames) and 3 higher-quality
  // representative images. Use actual source frames and record their PTS,
  // rather than asking fps filters to duplicate missing frames.
  const count=Math.max(4,Math.min(maxFrames,Math.ceil(requestedMs/(maxFrames>24?750:1500))));
  const interval=(actualSeconds/(count+1)).toFixed(6);
  let selection="select=if(isnan(prev_selected_t)\\,gte(t\\,"+interval+")\\,gte(t-prev_selected_t\\,"+interval+"))";
  let selectedTimes:number[]|undefined;
  // Optional attended-checkout sampling: a low-resolution, local-only pass
  // scores change inside the authorized rectangle. No image is sent to AI
  // until the ordinary immutable manifest and zone mask have been verified.
  // Both passes share the exact same original-frame cadence and indices.
  if(adaptiveBounds&&maxFrames>24&&count>=4){
   const {left,top,right,bottom}=adaptiveBounds;
   if([left,top,right,bottom].every(Number.isFinite)&&left>=0&&top>=0&&right<=1&&bottom<=1&&right-left>=.05&&bottom-top>=.05&&(right-left)*(bottom-top)<=.4){
    try{
     const cadence="select=if(isnan(prev_selected_t)\\,gte(t\\,0.25)\\,gte(t-prev_selected_t\\,0.25))";
     const crop="crop=w='iw*"+(right-left).toFixed(6)+"':h='ih*"+(bottom-top).toFixed(6)+"':x='iw*"+left.toFixed(6)+"':y='ih*"+top.toFixed(6)+"'";
     const result=await exec(exe,["-nostdin","-hide_banner","-loglevel","info","-xerror","-max_alloc","67108864","-filter_threads","1","-threads","2","-protocol_whitelist","file,pipe","-f","mov","-enable_drefs","0","-i",input,"-map","0:v:0","-an","-sn","-dn","-vf",cadence+","+crop+",scale=48:32,format=gray,showinfo","-fps_mode","passthrough","-frames:v","801","-f","rawvideo","-pix_fmt","gray","pipe:1"],{timeout:20000,killSignal:"SIGKILL",maxBuffer:3*1024*1024,env:{PATH:"/usr/bin:/bin",LANG:"C",NODE_ENV:"production"},encoding:"buffer",cwd:root});
     const times=[...result.stderr.toString("utf8").matchAll(/\bn:\s*\d+\s+pts:\s*-?\d+\s+pts_time:([\d.eE+-]+)/g)].map(m=>Number(m[1]));
     const stride=48*32;
     if(times.length>=2&&times.length<=801&&result.stdout.length===times.length*stride&&times.every((t,i)=>Number.isFinite(t)&&t>0&&t<=actualSeconds+.2&&(i===0||t>times[i-1]!))){
      const chosen=selectAdaptiveVideoIndices(times.map((t,i)=>({offsetMs:t*1000,pixels:result.stdout.subarray(i*stride,(i+1)*stride)})),count,priorityOffsetsMs.map(t=>Math.round(t*actualSeconds*1000/requestedMs)),pairedMotion);
      selection=cadence+",select="+chosen.map(i=>"eq(n\\,"+i+")").join("+");
      selectedTimes=chosen.map(i=>times[i]!);
     }
    }catch(error){if(pairedMotion)throw error;/* Legacy path retains verified uniform fallback. */}
    if(pairedMotion&&!selectedTimes)throw Error("pdv_frozen_sampling_unavailable");
   }
  }
  const filter=selection+",scale=w='min(960,iw)':h=-2,showinfo";
  const {stderr}=await exec(exe,["-nostdin","-hide_banner","-loglevel","info","-xerror","-max_alloc","67108864","-filter_threads","1","-threads","2","-protocol_whitelist","file,pipe","-f","mov","-enable_drefs","0","-i",input,"-map","0:v:0","-an","-sn","-dn","-vf",filter,"-fps_mode","passthrough","-frames:v",String(count),"-q:v","4",join(root,"frame-%03d.jpg")],{timeout:checkoutReview?18000:45000,killSignal:"SIGKILL",maxBuffer:2*1024*1024,env:{PATH:"/usr/bin:/bin",LANG:"C",NODE_ENV:"production"},encoding:"utf8",cwd:root});
  const files=(await readdir(root)).filter(x=>/^frame-\d{3}\.jpg$/.test(x)).sort();
  const times=[...stderr.matchAll(/\bn:\s*\d+\s+pts:\s*-?\d+\s+pts_time:([\d.eE+-]+)/g)].map(m=>Number(m[1]));
  if(files.length<2||files.length>count||times.length!==files.length)throw Error("pdv_recovery_frame_count");
  if(selectedTimes&&(selectedTimes.length!==times.length||times.some((t,i)=>Math.abs(t-selectedTimes![i]!)>.001)))throw Error("pdv_adaptive_pts_mismatch");
  const result:RecoveredVideoFrame[]=[];
  for(let i=0;i<files.length;i++){
   const t=times[i]!;
   if(!Number.isFinite(t)||t<0||t>actualSeconds+0.2)throw Error("pdv_recovery_frame_time");
   const offsetMs=Math.min(requestedMs,Math.max(0,Math.round(t/actualSeconds*requestedMs)));
   if(result.length&&offsetMs<=result[result.length-1]!.offsetMs)throw Error("pdv_recovery_frame_order");
   const raw=await readFile(join(root,files[i]!));
   if(raw.length>2*1024*1024)throw Error("pdv_recovery_frame_size");
   const gallery=checkoutReview||i===0||i===Math.floor((files.length-1)/2)||i===files.length-1;
   const cap=(gallery?80:36)*1024;
   let jpeg:Buffer|null=null;
   for(const width of gallery?[960,768,640,480]:[640,512,384,256]){
    for(const quality of [82,68,54,40]){
     const bytes=await sharp(raw,{limitInputPixels:4194304,failOn:"warning"}).resize({width,withoutEnlargement:true}).jpeg({quality}).toBuffer();
     if(bytes.length>=1024&&bytes.length<=cap){jpeg=bytes;break;}
    }
    if(jpeg)break;
   }
   if(!jpeg)throw Error("pdv_recovery_frame_budget");
   result.push({offsetMs,bytes:jpeg});
  }
  return result;
 }finally{await rm(root,{recursive:true,force:true});}
}

/** Customer gallery: exactly three original frames at the start, middle and
 * near the end. Independent of the AI sampling schedule and its retention. */
export async function extractSaleDisplayFrames(video:Buffer,actualSeconds:number):Promise<RecoveredVideoFrame[]>{
 if(video.length<10000||video.length>100*1024*1024||!Number.isFinite(actualSeconds)||actualSeconds<1||actualSeconds>200)throw Error("pdv_gallery_video_bounds");
 const root=await mkdtemp(join(tmpdir(),"monitoria-pdv-gallery-"));
 try{
  const compressed=await readFile(resolve("runtime-assets/pdv/ffmpeg.gz"));
  if(compressed.length>40*1024*1024||sha(compressed)!==compressedSha)throw Error("pdv_gallery_decoder_integrity");
  const binary=gunzipSync(compressed,{maxOutputLength:85*1024*1024});
  if(sha(binary)!==executableSha)throw Error("pdv_gallery_decoder_integrity");
  const exe=join(root,"ffmpeg"),input=join(root,"input.mp4");
  await writeFile(exe,binary,{mode:0o700});await writeFile(input,video,{mode:0o600});
  const mid=(actualSeconds/2).toFixed(6),end=(actualSeconds-Math.min(.5,actualSeconds/8)).toFixed(6);
  const selection="setpts=PTS-STARTPTS,select=if(isnan(prev_selected_t)\\,1\\,gte(t\\,"+mid+")*lt(prev_selected_t\\,"+mid+")+gte(t\\,"+end+")*lt(prev_selected_t\\,"+end+")),scale=w='min(960,iw)':h=-2,showinfo";
  const {stderr}=await exec(exe,["-nostdin","-hide_banner","-loglevel","info","-xerror","-max_alloc","67108864","-filter_threads","1","-threads","2","-protocol_whitelist","file,pipe","-f","mov","-enable_drefs","0","-i",input,"-map","0:v:0","-an","-sn","-dn","-vf",selection,"-fps_mode","passthrough","-frames:v","3","-q:v","4",join(root,"gallery-%03d.jpg")],{timeout:45000,killSignal:"SIGKILL",maxBuffer:2*1024*1024,env:{PATH:"/usr/bin:/bin",LANG:"C",NODE_ENV:"production"},encoding:"utf8",cwd:root});
  const files=(await readdir(root)).filter(x=>/^gallery-\d{3}\.jpg$/.test(x)).sort();
  const times=[...stderr.matchAll(/\bn:\s*\d+\s+pts:\s*-?\d+\s+pts_time:([\d.eE+-]+)/g)].map(m=>Math.round(Number(m[1])*1000));
  if(files.length!==3||times.length!==3||times.some((t,i)=>!Number.isFinite(t)||t<0||t>actualSeconds*1000+200||(i>0&&t<=times[i-1]!))||Math.abs(times[1]!-actualSeconds*500)>Math.max(500,actualSeconds*50)||times[2]!<actualSeconds*750)throw Error("pdv_gallery_incomplete");
  const frames:RecoveredVideoFrame[]=[];
  for(let i=0;i<3;i++){
   const raw=await readFile(join(root,files[i]!));
   if(raw.length>2*1024*1024)throw Error("pdv_gallery_frame_size");
   let jpeg:Buffer|null=null;
   for(const width of [960,768,640,480]){
    for(const quality of [82,68,54,40]){
     const bytes=await sharp(raw,{limitInputPixels:4194304,failOn:"warning"}).resize({width,withoutEnlargement:true}).jpeg({quality}).toBuffer();
     if(bytes.length>=1024&&bytes.length<=81920){jpeg=bytes;break;}
    }
    if(jpeg)break;
   }
   if(!jpeg)throw Error("pdv_gallery_frame_budget");
   frames.push({offsetMs:times[i]!,bytes:jpeg});
  }
  return frames;
 }finally{await rm(root,{recursive:true,force:true});}
}
