import { execFile } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, isAbsolute } from "node:path";
import { promisify } from "node:util";
const exec=promisify(execFile);

/** Leitor local para homologação de clipe autorizado. Não é captura ao vivo. */
export type LocalVideoFrame=Readonly<{timestamp:string;jpeg:Buffer}>;
export async function withLocalVideoFrames<T>(input:Readonly<{
  filePath:string; clipStartedAt:string; sampleEveryMs:number;
  consume:(frames:readonly LocalVideoFrame[])=>Promise<T>;
}>):Promise<T>{
  const start=/(?:Z|[+-]\d{2}:\d{2})$/i.test(input.clipStartedAt)?Date.parse(input.clipStartedAt):NaN;
  if(!isAbsolute(input.filePath)||!Number.isFinite(start)||!Number.isInteger(input.sampleEveryMs)||
     input.sampleEveryMs<250||input.sampleEveryMs>1000)throw new Error("pdv_video_input_invalid");
  const path=await realpath(input.filePath);
  const info=await stat(path);
  if(!info.isFile()||info.size<=0||info.size>100*1024*1024)throw new Error("pdv_video_size_invalid");
  // Restrição de protocolos impede que um arquivo de playlist abra recursos de rede.
  const probe=await exec("ffprobe",["-v","error","-protocol_whitelist","file,pipe",
    "-select_streams","v:0","-show_entries","format=duration,format_name:frame=best_effort_timestamp_time",
    "-of","json",path],{timeout:30000,maxBuffer:4*1024*1024});
  const parsed:unknown=JSON.parse(probe.stdout);
  if(!parsed||typeof parsed!=="object")throw new Error("pdv_video_metadata_invalid");
  const value=parsed as {format?:{duration?:string;format_name?:string};frames?:{best_effort_timestamp_time?:string}[]};
  const duration=Number(value.format?.duration);
  if(!value.format?.format_name?.split(",").includes("mp4")||!Number.isFinite(duration)||duration<=0||duration>310||
     !Array.isArray(value.frames)||value.frames.length<2||value.frames.length>20000)
    throw new Error("pdv_video_metadata_invalid");
  const timestamps=value.frames.map(frame=>Number(frame.best_effort_timestamp_time));
  if(timestamps.some((t,i)=>!Number.isFinite(t)||t<0||(i>0&&t<=timestamps[i-1]!)))
    throw new Error("pdv_video_timestamps_invalid");
  // Seleciona quadros existentes; não duplica quadros para aparentar cobertura.
  const indices:number[]=[];
  let next=0;
  for(let i=0;i<timestamps.length;i++){
    const ms=timestamps[i]!*1000;
    if(ms>=next){indices.push(i);next=ms+input.sampleEveryMs;}
  }
  if(indices.length<2||indices.length>1240)throw new Error("pdv_video_frame_limit");
  const dir=await mkdtemp(join(tmpdir(),"monitoria-pdv-"));
  try{
    const select=indices.map(i=>`eq(n\\,${i})`).join("+");
    await exec("ffmpeg",["-nostdin","-v","error","-protocol_whitelist","file,pipe","-i",path,
      "-vf",`select=${select},scale=640:640:force_original_aspect_ratio=decrease`,
      "-fps_mode","passthrough","-frames:v",String(indices.length),"-q:v","4",join(dir,"%06d.jpg")],
      {timeout:120000,maxBuffer:128*1024});
    const frames:LocalVideoFrame[]=[];
    let totalBytes=0;
    // clipStartedAt é o instante verificado do primeiro quadro, não o PTS 0.
    const firstPts=timestamps[0]!;
    for(let i=0;i<indices.length;i++){
      const jpeg=await readFile(join(dir,String(i+1).padStart(6,"0")+".jpg"));
      totalBytes+=jpeg.length;
      if(jpeg.length>1024*1024||totalBytes>64*1024*1024)throw new Error("pdv_video_frame_size_invalid");
      frames.push({timestamp:new Date(start+Math.round((timestamps[indices[i]!]!-firstPts)*1000)).toISOString(),jpeg});
    }
    return await input.consume(frames);
  }finally{await rm(dir,{recursive:true,force:true});}
}
