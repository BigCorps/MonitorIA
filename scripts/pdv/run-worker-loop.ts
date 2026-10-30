import {spawn} from "node:child_process";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
export type IterationStatus="off"|"idle"|"recorded"|"lease_lost"|"unavailable";
export class WorkerTerminationUncertain extends Error {constructor(){super("pdv_worker_termination_uncertain");}}
/** Internal Linux launcher. On hard timeout, do not automatically retry: the
 * nested inference supervisor owns a separate process group. Host cgroup
 * teardown must verify every descendant stopped before restarting the loop. */
export function launchWorkerIteration(command:string,args:readonly string[],timeoutMs=145000):Promise<IterationStatus>{
 if(process.platform!=="linux"||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>145000)throw new Error("pdv_worker_launch_invalid");
 return new Promise((done,fail)=>{
  const child=spawn(command,[...args],{detached:true,stdio:["ignore","pipe","pipe"]});
  let output="",unsafe=false;
  const stop=()=>{unsafe=true;if(child.pid){try{process.kill(-child.pid,"SIGKILL");}catch{}}};
  const timer=setTimeout(stop,timeoutMs);
  child.stdout.on("data",chunk=>{if(unsafe)return;output+=String(chunk);if(Buffer.byteLength(output)>8192)stop();});
  child.stderr.resume();
  child.on("error",()=>{/* close follows error; avoid leaking command/path */});
  child.on("close",code=>{
   clearTimeout(timer);
   if(unsafe){fail(new WorkerTerminationUncertain());return;}
   if(code!==0){if(!child.pid)done("unavailable");else fail(new WorkerTerminationUncertain());return;}
   try{const value:unknown=JSON.parse(output);const status=(value as {status?:unknown})?.status;
    if(!["off","idle","recorded","lease_lost","unavailable"].includes(String(status)))throw new Error();
    done(status as IterationStatus);
   }catch{fail(new WorkerTerminationUncertain());}
  });
 });
}
const pause=(ms:number,signal:AbortSignal)=>new Promise<void>(resolve=>{
 if(signal.aborted){resolve();return;}
 const finish=()=>{clearTimeout(timer);signal.removeEventListener("abort",finish);resolve();};
 const timer=setTimeout(finish,ms);signal.addEventListener("abort",finish,{once:true});
});
/** Discovery finishes before a worker can acquire a lease. No overlap. */
export async function discoverThenProcess(discover:()=>Promise<IterationStatus>,process:()=>Promise<IterationStatus>,signal:AbortSignal):Promise<IterationStatus>{
 const found=await discover();
 if(signal.aborted||found==="off")return "off";
 if(found==="unavailable")return "unavailable";
 return process();
}
export async function runVisualWorkerLoop(input:{enabled:boolean;signal:AbortSignal;maxIterations?:number;once:()=>Promise<IterationStatus>;wait?:(ms:number,signal:AbortSignal)=>Promise<void>}){
 if(!input.enabled)return {status:"off" as const,iterations:0};
 const max=input.maxIterations??10000;
 if(!Number.isInteger(max)||max<1||max>10000)throw new Error("pdv_worker_iteration_limit");
 let iterations=0,failures=0;
 while(!input.signal.aborted&&iterations<max){
  let status:IterationStatus;
  try{status=await input.once();}
  catch(error){if(error instanceof WorkerTerminationUncertain)return {status:"halted" as const,iterations:iterations+1};status="unavailable";}
  iterations++;
  if(status==="off")return {status:"off" as const,iterations};
  failures=status==="unavailable"?Math.min(failures+1,6):0;
  if(input.signal.aborted||iterations>=max)break;
  const delay=failures?Math.min(60000,1000*2**failures):status==="recorded"?1000:5000;
  await (input.wait??pause)(delay,input.signal);
 }
 return {status:"stopped" as const,iterations};
}
async function main(){
 const enabled=process.env.PDV_VISUAL_LOOP_ENABLED==="true"&&process.env.PDV_VISUAL_WORKER_ENABLED==="true";
 const controller=new AbortController();
 const stop=()=>controller.abort();process.once("SIGTERM",stop);process.once("SIGINT",stop);
 try{
  const result=await runVisualWorkerLoop({enabled,signal:controller.signal,once:()=>discoverThenProcess(
    ()=>launchWorkerIteration(process.execPath,["--import","tsx",resolve("scripts/pdv/discover-jobs.ts")],25000),
    ()=>launchWorkerIteration(process.execPath,["--import","tsx",resolve("scripts/pdv/visual-worker.ts")]),controller.signal)});
  process.stdout.write(JSON.stringify(result)+"\n");if(result.status==="halted")process.exitCode=2;
 }finally{process.removeListener("SIGTERM",stop);process.removeListener("SIGINT",stop);}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(()=>{process.stderr.write("pdv_worker_loop_unavailable\n");process.exitCode=1;});
