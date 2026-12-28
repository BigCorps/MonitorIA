import {createHash,randomUUID} from "node:crypto";
import {createReadStream} from "node:fs";
import {mkdir,lstat,readdir,readFile,writeFile,rename,copyFile,rm} from "node:fs/promises";
import path from "node:path";
import {authorizeIntegrationCapture,type IntegrationCaptureScope} from "./authorization.js";
import {uploadPdvSequence,type SequenceUploadInput} from "./sequence-upload.js";

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha=/^[a-f0-9]{64}$/;
const ttl=86400000,maxBytes=500*1024*1024,maxClipBytes=100*1024*1024,maxItems=50,maxAttempts=8;
type Item={version:1;sessionId:string;expected:IntegrationCaptureScope;startedAt:string;endedAt:string;sha256:string;byteSize:number;expiresAt:number;attempts:number;nextAt:number};
type Enqueue=Readonly<{enabled:boolean;authenticatedAssignment:unknown;expected:IntegrationCaptureScope;sessionId:string;startedAt:string;endedAt:string;filePath:string;sha256:string}>;
export type OutboxContext=Readonly<{enabled:boolean;apiBaseUrl:string;agentToken:string;assignmentFor:(cameraId:string,expected?:IntegrationCaptureScope)=>unknown}>;
async function hash(file:string){const h=createHash("sha256");for await(const b of createReadStream(file))h.update(b);return h.digest("hex");}
function valid(v:unknown):v is Item{
 if(!v||typeof v!=="object")return false;const a=v as Item;
 return Object.keys(a).sort().join(",")==="attempts,byteSize,endedAt,expected,expiresAt,nextAt,sessionId,sha256,startedAt,version"&&a.version===1&&typeof a.sessionId==="string"&&uuid.test(a.sessionId)&&typeof a.sha256==="string"&&sha.test(a.sha256)&&Number.isSafeInteger(a.byteSize)&&a.byteSize>0&&a.byteSize<=maxClipBytes&&Number.isSafeInteger(a.attempts)&&a.attempts>=0&&a.attempts<=maxAttempts&&Number.isFinite(a.expiresAt)&&Number.isFinite(a.nextAt)&&typeof a.startedAt==="string"&&typeof a.endedAt==="string"&&/(?:Z|[+-]\d{2}:\d{2})$/i.test(a.startedAt)&&/(?:Z|[+-]\d{2}:\d{2})$/i.test(a.endedAt)&&Date.parse(a.endedAt)>Date.parse(a.startedAt)&&Date.parse(a.endedAt)-Date.parse(a.startedAt)<=1800000&&!!a.expected&&Object.keys(a.expected).sort().join(",")==="branchId,cameraId,organizationId,terminalId,zoneId"&&[a.expected.organizationId,a.expected.cameraId,a.expected.zoneId].every(x=>typeof x==="string"&&uuid.test(x))&&/^[1-9]\d{0,9}$/.test(a.expected.branchId)&&/^[a-f0-9]{12}$/i.test(a.expected.terminalId);
}
/** Private local outbox: copies only authorized existing clips, never credentials
 * or camera URLs. One service instance serializes mutations; the existing Agent
 * process lock remains responsible for preventing two hosts sharing a data dir. */
export class PdvSequenceOutbox{
 private serial:Promise<unknown>=Promise.resolve();
 constructor(private readonly root:string,private readonly deps:{now?:()=>number;upload?:typeof uploadPdvSequence}={}){}
 private run<T>(fn:()=>Promise<T>):Promise<T>{const result=this.serial.then(fn,fn);this.serial=result.catch(()=>undefined);return result;}
 private async entries(){
  await mkdir(this.root,{recursive:true,mode:0o700});const items:Item[]=[];
  for(const name of await readdir(this.root)){
   if(/^\.pending-[a-f0-9-]{36}$/i.test(name)){await rm(path.join(this.root,name),{recursive:true,force:true});continue;}
   if(!uuid.test(name))continue;const directory=path.join(this.root,name);
   try{
    if(!(await lstat(directory)).isDirectory())continue;
    const metadata=path.join(directory,"item.json"),media=path.join(directory,"clip.mp4");
    const ms=await lstat(metadata),cs=await lstat(media);
    if(!ms.isFile()||ms.size>4096||!cs.isFile())throw new Error();
    const item:unknown=JSON.parse(await readFile(metadata,"utf8"));
    if(!valid(item)||item.sessionId!==name||item.byteSize!==cs.size)throw new Error();
    if(item.expiresAt<=(this.deps.now??Date.now)()||item.attempts>=maxAttempts){await rm(directory,{recursive:true,force:true});continue;}
    items.push(item);
   }catch{await rm(directory,{recursive:true,force:true}).catch(()=>undefined);}
  }
  return items;
 }
 enqueue(input:Enqueue){return this.run(async()=>{
  if(!input.enabled)return {status:"off" as const};
  const now=(this.deps.now??Date.now)(),assignment=input.authenticatedAssignment as {maxGapMs?:number}|null;
  const permission=authorizeIntegrationCapture({enabled:true,authenticatedAssignment:assignment,expected:input.expected,source:{temporalVideo:true,maximumGapMs:assignment?.maxGapMs??NaN},nowMs:now});
  if(!permission.allowed||!uuid.test(input.sessionId)||!sha.test(input.sha256))return {status:"denied" as const};
  const items=await this.entries(),existing=items.find(i=>i.sessionId===input.sessionId);
  if(existing)return {status:existing.sha256===input.sha256&&JSON.stringify(existing.expected)===JSON.stringify(input.expected)&&existing.startedAt===input.startedAt&&existing.endedAt===input.endedAt?"queued" as const:"conflict" as const};
  const source=await lstat(input.filePath);if(!source.isFile()||source.size<1||source.size>maxClipBytes)return {status:"limited" as const};
  if(items.length>=maxItems||items.reduce((n,i)=>n+i.byteSize,0)+source.size>maxBytes)return {status:"limited" as const};
  const item:Item={version:1,sessionId:input.sessionId,expected:input.expected,startedAt:input.startedAt,endedAt:input.endedAt,sha256:input.sha256,byteSize:source.size,expiresAt:now+ttl,attempts:0,nextAt:now};
  if(!valid(item))return {status:"denied" as const};
  const staging=path.join(this.root,`.pending-${randomUUID()}`),destination=path.join(this.root,input.sessionId);
  try{
   await mkdir(staging,{mode:0o700});await copyFile(input.filePath,path.join(staging,"clip.mp4"));
   if(await hash(path.join(staging,"clip.mp4"))!==input.sha256)throw new Error();
   await writeFile(path.join(staging,"item.json"),JSON.stringify(item),{mode:0o600});await rename(staging,destination);
   return {status:"queued" as const};
  }finally{await rm(staging,{recursive:true,force:true});}
 });}
 drain(context:OutboxContext){return this.run(async()=>{
  if(!context.enabled)return {status:"off" as const};
  const now=(this.deps.now??Date.now)(),items=await this.entries(),item=items.sort((a,b)=>a.nextAt-b.nextAt).find(i=>i.nextAt<=now);
  if(!item)return {status:"idle" as const};
  const directory=path.join(this.root,item.sessionId),assignment=context.assignmentFor(item.expected.cameraId,item.expected) as {maxGapMs?:number}|null;
  const permission=authorizeIntegrationCapture({enabled:true,authenticatedAssignment:assignment,expected:item.expected,source:{temporalVideo:true,maximumGapMs:assignment?.maxGapMs??NaN},nowMs:now});
  if(!permission.allowed){
   // No upload on stale/revoked capability. Keep short-lived work for a fresh
   // authenticated config, while TTL still bounds disk use.
   const temp=path.join(directory,"item.next.json");await writeFile(temp,JSON.stringify({...item,nextAt:now+30000}),{mode:0o600});await rename(temp,path.join(directory,"item.json"));
   return {status:"denied" as const};
  }
  if(await hash(path.join(directory,"clip.mp4"))!==item.sha256){await rm(directory,{recursive:true,force:true});return {status:"invalid" as const};}
  // Persist attempt BEFORE network: restart never resets the retry budget.
  const updated:Item={...item,attempts:item.attempts+1,nextAt:now+Math.min(1800000,30000*2**item.attempts)};
  const temp=path.join(directory,"item.next.json");await writeFile(temp,JSON.stringify(updated),{mode:0o600});await rename(temp,path.join(directory,"item.json"));
  const request:SequenceUploadInput={enabled:true,authenticatedAssignment:assignment,expected:item.expected,sessionId:item.sessionId,startedAt:item.startedAt,endedAt:item.endedAt,filePath:path.join(directory,"clip.mp4"),apiBaseUrl:context.apiBaseUrl,agentToken:context.agentToken};
  const result=await (this.deps.upload??uploadPdvSequence)(request).catch(()=>({status:"unavailable" as const}));
  if(result.status==="submitted"||result.status==="invalid"||result.status==="inconclusive"||updated.attempts>=maxAttempts)await rm(directory,{recursive:true,force:true});
  return {status:result.status};
 });}
}
