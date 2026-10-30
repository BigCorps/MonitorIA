import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { z } from "zod";
import type { LocalVideoFrame } from "./local-video-frames";
import { rawFramesSchema } from "./object-tracker";
export const modelDigest="c789161ed43c8269fcd4e67c67eeeb4e80c622da2eb296a20bc6007bd18a0b7d";
const metrics=z.object({wallMs:z.number().nonnegative(),cpuMs:z.number().nonnegative(),peakRssKiB:z.number().nonnegative(),frames:z.number().int().positive(),modelSha256:z.literal(modelDigest),runtime:z.string().max(50),providerCalls:z.literal(0),providerCostUsd:z.literal(0),computeCostUsd:z.null()}).strict();
export async function detectLocalObjects(frames:readonly LocalVideoFrame[],modelPath:string){
  const input=JSON.stringify({frames:frames.map(f=>({timestamp:f.timestamp,jpeg:f.jpeg.toString("base64")}))});
  if(Buffer.byteLength(input)>96*1024*1024)throw new Error("pdv_detector_input_limit");
  const stdout=await new Promise<string>((done,fail)=>{
    const child=spawn("python",[resolve("scripts/pdv/detect.py"),modelPath],{stdio:["pipe","pipe","pipe"]});
    let output="",settled=false;
    const finish=(error?:Error)=>{if(settled)return;settled=true;clearTimeout(timer);error?fail(error):done(output);};
    const timer=setTimeout(()=>{child.kill("SIGKILL");finish(new Error("pdv_detector_timeout"));},120000);
    child.stdout.on("data",chunk=>{output+=String(chunk);if(output.length>16*1024*1024){child.kill("SIGKILL");finish(new Error("pdv_detector_output_limit"));}});
    child.stderr.resume();
    child.on("error",()=>finish(new Error("pdv_detector_unavailable")));
    child.stdin.on("error",()=>finish(new Error("pdv_detector_input_failed")));
    child.on("close",code=>finish(code===0?undefined:new Error("pdv_detector_failed")));
    child.stdin.end(input);
  });
  const result=z.object({frames:rawFramesSchema,metrics}).strict().parse(JSON.parse(stdout));
  if(result.frames.length!==frames.length||result.metrics.frames!==frames.length||result.frames.some((f,i)=>f.timestamp!==frames[i]?.timestamp))throw new Error("pdv_detector_sequence_changed");
  return result;
}
