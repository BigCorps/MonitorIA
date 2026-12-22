import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";
import {copyFile,lstat,mkdir,readFile,readdir,rename,rm,statfs,writeFile} from "node:fs/promises";
import path from "node:path";
import {resolvePaths} from "../paths.js";
import {protectVideoFiles} from "../v102/disk-budget.js";
import type {PdvSaleClipRequest} from "./sale-clip-worker.js";

const TTL=45*60_000;
const MAX_BYTES=100*1024*1024;
const MAX_FILES=4;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const cacheName=/^pdv-fiscal-[a-f0-9-]{36}\.mp4$/i;
const identity=(j:PdvSaleClipRequest)=>JSON.stringify([j.requestId,j.cameraId,j.zoneId,j.branchCode,j.terminalId,j.partIndex,j.partCount,j.clipStartsAt,j.clipEndsAt,j.durationSeconds,
 ...(j.localReceipt?[createHash("sha256").update(JSON.stringify([j.organizationId,j.localReceipt.provider,j.localReceipt.moduleId,j.localReceipt.saleId])).digest("hex")]:[])]);
async function digest(file:string){
 const h=createHash("sha256");
 for await(const bytes of createReadStream(file))h.update(bytes);
 return h.digest("hex");
}
async function checkedFile(file:string){
 const s=await lstat(file);
 if(!s.isFile()||s.isSymbolicLink()||s.size<10000||s.size>MAX_BYTES)throw Error("fiscal_cache_invalid");
 return s;
}
export type FiscalClipCache=Readonly<{
 load:(job:PdvSaleClipRequest)=>Promise<{path:string;release:()=>void}|null>;
 store:(job:PdvSaleClipRequest,file:string)=>Promise<void>;
 remove:(job:PdvSaleClipRequest)=>Promise<void>;
}>;
/** The existing global video budget scans this evidence directory. No separate
 * unbounded spool, and no persistent signed URLs or claim tokens. */
export function makeFiscalClipCache(root:()=>Promise<string>,now=Date.now,readFilesystem:(directory:string)=>Promise<{bavail:number;bsize:number;blocks:number}>=statfs):FiscalClipCache{
 async function locate(j:PdvSaleClipRequest){
  if(!uuid.test(j.cameraId)||!uuid.test(j.requestId))throw Error("fiscal_cache_scope");
  const dir=path.join(await root(),"event-video-evidence",j.cameraId);
  return {dir,file:path.join(dir,"pdv-fiscal-"+j.requestId+".mp4")};
 }
 async function clear(file:string){
  await Promise.all([rm(file,{force:true}),rm(file+".json",{force:true})]);
 }
 async function sweep(dir:string,current:string){
  const entries=await readdir(dir,{withFileTypes:true}).catch(()=>[]);
  let retained=0;
  for(const e of entries){
   if(!e.isFile())continue;
   const file=path.join(dir,e.name);
   if(/^pdv-fiscal-[a-f0-9-]{36}\.mp4\.(?:tmp|json\.tmp|preview\.jpg)$/i.test(e.name)){
    const info=await lstat(file).catch(()=>null);
    if(info&&info.mtimeMs<now()-TTL)await rm(file,{force:true}).catch(()=>undefined);
    continue;
   }
   if(!cacheName.test(e.name))continue;
   const info=await lstat(file).catch(()=>null);
   if(!info)continue;
   if(info.mtimeMs<now()-TTL){await clear(file).catch(()=>undefined);continue;}
   if(file!==current)retained++;
  }
  return retained;
 }
 return {
  async load(j){
   const {dir,file}=await locate(j);
   await sweep(dir,file);
   const release=protectVideoFiles([file]);
   try{
    const info=await checkedFile(file);
    const metaInfo=await lstat(file+".json");
    if(!metaInfo.isFile()||metaInfo.isSymbolicLink()||metaInfo.size>4096||info.mtimeMs<now()-TTL)throw Error("fiscal_cache_invalid");
    const m=JSON.parse(await readFile(file+".json","utf8"));
    if(m.identity!==identity(j)||m.bytes!==info.size||typeof m.sha256!=="string"||m.sha256!==await digest(file))throw Error("fiscal_cache_mismatch");
    return {path:file,release};
   }catch{release();return null;}
  },
  async store(j,source){
   const {dir,file}=await locate(j);
   const size=(await checkedFile(source)).size;
   await mkdir(dir,{recursive:true,mode:0o700});
   if(await sweep(dir,file)>=MAX_FILES)return;
   const fs=await readFilesystem(dir);
   const free=Number(fs.bavail)*Number(fs.bsize),total=Number(fs.blocks)*Number(fs.bsize);
   if(!Number.isFinite(free)||free-size<Math.max(4*1024**3,total*.05))return;
   const partial=file+".tmp",meta=file+".json.tmp";
   const release=protectVideoFiles([file,partial]);
   try{
    await copyFile(source,partial);
    const info=await checkedFile(partial);
    const sha256=await digest(partial);
    if(info.size!==size||sha256!==await digest(source))throw Error("fiscal_cache_copy");
    await writeFile(meta,JSON.stringify({identity:identity(j),bytes:size,sha256}),{encoding:"utf8",mode:0o600});
    await rename(partial,file);
    await rename(meta,file+".json");
   }finally{
    release();
    await Promise.all([rm(partial,{force:true}),rm(meta,{force:true})]).catch(()=>undefined);
   }
  },
  async remove(j){const {file}=await locate(j);await clear(file);}
 };
}
export const fiscalClipCache=makeFiscalClipCache(async()=>(await resolvePaths()).root);
