import {spawn} from "node:child_process";
import {resolve} from "node:path";
import {pilotManifestSchema} from "../../src/pdv-legal/pilot-manifest";
import {readPilotReport} from "../../src/pdv-legal/pilot-report";

/** Internal supervisor: completion is reported only after the process group exits. */
export function supervisePdvProcess(command:string,args:readonly string[],input:string,timeoutMs:number):Promise<string>{
  if(Buffer.byteLength(input)>2*1024*1024||!Number.isFinite(timeoutMs)||timeoutMs<=0||timeoutMs>120000)
    return Promise.reject(new Error("pdv_process_input_invalid"));
  if(process.platform==="win32")return Promise.reject(new Error("pdv_process_platform_unsupported"));
  return new Promise((done,fail)=>{
    const child=spawn(command,[...args],{detached:true,stdio:["pipe","pipe","pipe"]});
    let output="",failure:Error|undefined;
    const kill=(code:string)=>{
      failure??=new Error(code);
      if(child.pid){try{process.kill(-child.pid,"SIGKILL");}catch{/* already exited */}}
    };
    const timer=setTimeout(()=>kill("pdv_process_timeout"),timeoutMs);
    child.stdout.on("data",chunk=>{if(failure)return;output+=String(chunk);if(Buffer.byteLength(output)>256*1024)kill("pdv_process_output_limit");});
    child.stderr.resume();
    child.stdin.on("error",()=>kill("pdv_process_input_failed"));
    child.on("error",()=>{failure??=new Error("pdv_process_unavailable");});
    child.on("close",code=>{clearTimeout(timer);if(failure||code!==0)fail(failure??new Error("pdv_process_failed"));else done(output);});
    child.stdin.end(input);
  });
}

/** Linux worker adapter; no network, credentials or provider calls are added. */
export async function processPdvManifestSupervised(raw:unknown,deadline:string,modelPath:string){
  const manifest=pilotManifestSchema.parse(raw);
  const end=Date.parse(deadline);
  if(!Number.isFinite(end)||end!==Date.parse(manifest.deadline)||end<=Date.now())throw new Error("pdv_process_deadline");
  const output=await supervisePdvProcess(process.execPath,["--import","tsx",resolve("scripts/pdv/process.ts"),resolve(modelPath)],JSON.stringify(manifest),Math.min(120000,end-Date.now()));
  return readPilotReport(output,{...manifest,evidenceIds:manifest.clips.map(c=>c.assetId)});
}
