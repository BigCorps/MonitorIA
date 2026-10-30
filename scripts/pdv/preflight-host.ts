import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {stat,access} from "node:fs/promises";
import {createReadStream} from "node:fs";
import {constants} from "node:fs";
import {createHash} from "node:crypto";
import {isAbsolute,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {getAuthorizedPdvBranches} from "../../src/pdv-legal/authorized-terminals";
const exec=promisify(execFile);
const expectedModel="c789161ed43c8269fcd4e67c67eeeb4e80c622da2eb296a20bc6007bd18a0b7d";
export type PreflightDependencies={platform:string;nodeVersion:string;env:Record<string,string|undefined>;uid:number|undefined;
 run:(command:string,args:readonly string[])=>Promise<string>;
 file:(path:string)=>Promise<{regular:boolean;directory:boolean;mode:number;uid:number;size:number}>;
 readable:(path:string)=>Promise<void>;hash:(path:string)=>Promise<string>};
export type PreflightReport={status:"prepared"|"start_checks_passed"|"blocked";checks:readonly {code:string;ok:boolean}[];operationalValidation:"not_performed"};
/** Read-only and offline. Passing never proves database gates, camera calibration or model accuracy. */
export async function preflightHost(deps:PreflightDependencies,forStart=false):Promise<PreflightReport>{
 const checks:{code:string;ok:boolean}[]=[];
 const add=(code:string,ok:boolean)=>checks.push({code,ok});
 add("linux_required",deps.platform==="linux");add("node_22_required",/^v?22\./.test(deps.nodeVersion));
 const env=deps.env;
 const required=["NEXT_PUBLIC_SUPABASE_URL","SUPABASE_SERVICE_ROLE_KEY","PDV_LEGAL_PILOT_ORGANIZATION_ID","PDV_LEGAL_VERIFIED_TERMINALS_JSON","PDV_VISUAL_MODEL_PATH","PDV_VISUAL_WORK_DIR"];
 for(const key of required)add(`configured_${key.toLowerCase()}`,typeof env[key]==="string"&&env[key]!.trim().length>0);
 let urlOkay=false;try{const url=new URL(env.NEXT_PUBLIC_SUPABASE_URL??"");urlOkay=url.protocol==="https:"&&!url.username&&!url.password&&!url.search&&!url.hash;}catch{}
 add("supabase_https",urlOkay);
 add("organization_uuid",/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(env.PDV_LEGAL_PILOT_ORGANIZATION_ID??""));
 add("authorized_terminal_inventory",getAuthorizedPdvBranches(env.PDV_LEGAL_VERIFIED_TERMINALS_JSON,env.PDV_LEGAL_PILOT_ORGANIZATION_ID??"").some(b=>b.code==="37766"));
 add("activation_flags",forStart?env.PDV_VISUAL_WORKER_ENABLED==="true"&&env.PDV_VISUAL_LOOP_ENABLED==="true":env.PDV_VISUAL_WORKER_ENABLED!=="true"&&env.PDV_VISUAL_LOOP_ENABLED!=="true");
 add("formal_authorization",env.PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED==="true"&&env.PDV_LEGAL_INTEGRATION_SCOPE_VERIFIED==="true");
 const probes:[string,string,readonly string[],(output:string)=>boolean][]=[
  ["python_runtime","python",["-c","import sys,json; import cv2,numpy; print(json.dumps({'python':list(sys.version_info[:2]),'opencv':cv2.__version__,'numpy':numpy.__version__}))"],s=>{const p=JSON.parse(s);return p.python[0]===3&&p.python[1]>=10&&p.opencv==="4.12.0"&&p.numpy==="2.2.6";}],
  ["ffmpeg_available","ffmpeg",["-version"],s=>/^ffmpeg version /m.test(s)],
  ["ffprobe_available","ffprobe",["-version"],s=>/^ffprobe version /m.test(s)],
  ["gnu_timeout","timeout",["--version"],s=>/GNU coreutils/.test(s)],
 ];
 for(const [code,command,args,validate] of probes){try{add(code,validate(await deps.run(command,args)));}catch{add(code,false);}}
 const work=env.PDV_VISUAL_WORK_DIR??"";
 add("private_tmpdir_configured",env.TMPDIR===work&&isAbsolute(work));
 try{const s=await deps.file(work);add("private_work_directory",isAbsolute(work)&&s.directory&&(s.mode&0o700)===0o700&&(s.mode&0o077)===0&&deps.uid!==undefined&&s.uid===deps.uid);await deps.readable(work);}catch{add("private_work_directory",false);}
 const model=env.PDV_VISUAL_MODEL_PATH??"";
 try{const s=await deps.file(model);await deps.readable(model);add("model_file",isAbsolute(model)&&s.regular&&s.size>0&&s.size<=100*1024*1024);add("model_sha256",s.regular&&s.size<=100*1024*1024&&(await deps.hash(model))===expectedModel);}catch{add("model_file",false);add("model_sha256",false);}
 if(env.PDV_VISUAL_ENV_FILE){try{const s=await deps.file(env.PDV_VISUAL_ENV_FILE);add("private_env_file",isAbsolute(env.PDV_VISUAL_ENV_FILE)&&s.regular&&(s.mode&0o077)===0&&(s.uid===deps.uid||s.uid===0));}catch{add("private_env_file",false);}}
 return {status:checks.every(c=>c.ok)?forStart?"start_checks_passed":"prepared":"blocked",checks,operationalValidation:"not_performed"};
}
export function localPreflightDependencies():PreflightDependencies{return {platform:process.platform,nodeVersion:process.version,env:process.env,uid:process.getuid?.(),
 run:async(command,args)=>{const r=await exec(command,[...args],{timeout:10000,maxBuffer:64*1024,killSignal:"SIGKILL"});return r.stdout;},
 file:async path=>{const s=await stat(path);return {regular:s.isFile(),directory:s.isDirectory(),mode:s.mode,uid:s.uid,size:s.size};},
 readable:async path=>{await access(path,constants.R_OK);},hash:async path=>{const h=createHash("sha256");for await(const part of createReadStream(path))h.update(part);return h.digest("hex");}};}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const args=process.argv.slice(2);
 if(args.some(a=>a!=="--for-start")||args.length>1){process.stderr.write("pdv_preflight_arguments_invalid\n");process.exitCode=2;}
 else preflightHost(localPreflightDependencies(),args.includes("--for-start")).then(r=>{process.stdout.write(JSON.stringify(r)+"\n");if(r.status==="blocked")process.exitCode=1;}).catch(()=>{process.stderr.write("pdv_preflight_unavailable\n");process.exitCode=1;});
}
