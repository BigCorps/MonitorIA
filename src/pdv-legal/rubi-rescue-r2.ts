/** Server transport only. The authenticated resolver supplies the sealed
 * media profile, its authority scope digest and a server-selected descriptor.
 * No request paths, public URLs, media writes, retries or cross-day listing. */
import {createHash} from "node:crypto";
import {GetObjectCommand,ListObjectsV2Command,S3Client} from "@aws-sdk/client-s3";
import type {RubiCatalogConfig} from "./rubi-visit-catalog-service";

type Media=RubiCatalogConfig["media"];
type RescueObject={name:string;size:number;etag:string};
const BUCKET="monitoria-rubi-producao",LIMIT=125,MAX=21*1024*1024;
const NAME=/^(?:PARCIAL-[12]-)?CAIXA-(?:[01]\d|2[0-3])[0-5]\d[0-5]\d-(?:[01]\d|2[0-3])[0-5]\d[0-5]\d-\d{3}-([a-f0-9]{64})\.mp4$/;
const TAG=/^"[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}"$/;
function unavailable():never{throw Error("rubi_rescue_unavailable");}

function validate({name,size,etag}:RescueObject){
 const match=typeof name==="string"&&NAME.exec(name);
 if(!match||!Number.isSafeInteger(size)||size<=0||size>MAX||typeof etag!=="string"||!TAG.test(etag))return unavailable();
 return match[1];
}
async function scoped<T>(media:Media,sd:string,timeout:number,
 run:(client:S3Client,prefix:string,signal:AbortSignal)=>Promise<T>):Promise<T>{
 try{
  const {scope,accountId,accessKeyId,secretAccessKey}=media;
  if(typeof window!=="undefined"||media.enabled!==true||media.bucket!==BUCKET||
     typeof accountId!=="string"||!/^[a-f0-9]{32}$/.test(accountId)||!accessKeyId||!secretAccessKey||
     typeof sd!=="string"||!/^[a-f0-9]{64}$/.test(sd)||!Array.isArray(scope)||scope.length!==2||
     !scope[0].camera||!scope[1].camera||scope[0].camera===scope[1].camera||
     !scope[0].organization||scope[0].organization!==scope[1].organization||
     scope[0].unit!==scope[1].unit||scope[0].establishment!==scope[1].establishment||
     scope[0].repository!==scope[1].repository)return unavailable();
  const client=new S3Client({region:"auto",endpoint:"https://"+accountId+".r2.cloudflarestorage.com",
   forcePathStyle:true,credentials:{accessKeyId,secretAccessKey},maxAttempts:1,
   requestChecksumCalculation:"WHEN_REQUIRED",responseChecksumValidation:"WHEN_REQUIRED"});
  try{return await run(client,"resgate-caixa/v1/"+sd+"/2026-12-31/videos/",AbortSignal.timeout(timeout));}
  finally{client.destroy();}
 }catch{return unavailable();}
}

export async function listRescueObjects(media:Media,scopeDigest:string):Promise<RescueObject[]>{
 return scoped(media,scopeDigest,9000,async(client,prefix,abortSignal)=>{
  const list=await client.send(new ListObjectsV2Command({Bucket:BUCKET,Prefix:prefix,MaxKeys:LIMIT+1}),{abortSignal});
  const rows=list.Contents??[];
  if(abortSignal.aborted||list.$metadata.httpStatusCode!==200||list.IsTruncated!==false||list.NextContinuationToken||
     list.CommonPrefixes?.length||list.Name!==undefined&&list.Name!==BUCKET||list.Prefix!==undefined&&list.Prefix!==prefix||
     !Array.isArray(rows)||rows.length>LIMIT||list.KeyCount!==undefined&&list.KeyCount!==rows.length)return unavailable();
  const seen=new Set<string>();
  return rows.map(row=>{
   if(!row.Key?.startsWith(prefix)||row.Size===undefined||!row.ETag)return unavailable();
   const obj={name:row.Key.slice(prefix.length),size:row.Size,etag:row.ETag};
   validate(obj);
   if(seen.has(obj.name))return unavailable();
   seen.add(obj.name);
   return obj;
  });
 });
}

export async function readRescueObject(media:Media,scopeDigest:string,obj:RescueObject):Promise<Uint8Array>{
 return scoped(media,scopeDigest,18000,async(client,prefix,abortSignal)=>{
  const {name,size,etag}=obj,digest=validate({name,size,etag});
  const result=await client.send(new GetObjectCommand({Bucket:BUCKET,Key:prefix+name,
   IfMatch:etag}),{abortSignal});
  const body=result.Body;
  try{
   if(abortSignal.aborted||result.$metadata.httpStatusCode!==200||result.ETag!==etag||result.ContentLength!==size||
      result.ContentRange||result.ContentEncoding||result.DeleteMarker||
      !["video/mp4","application/octet-stream"].includes(result.ContentType??"")||
      !body||!(Symbol.asyncIterator in body))return unavailable();
   const hash=createHash("sha256"),out=new Uint8Array(size);
   let offset=0;
   for await(const chunk of body as AsyncIterable<Uint8Array>){
    if(abortSignal.aborted||!(chunk instanceof Uint8Array)||offset+chunk.byteLength>size)return unavailable();
    out.set(chunk,offset);hash.update(chunk);offset+=chunk.byteLength;
   }
   if(abortSignal.aborted||offset!==size||hash.digest("hex")!==digest)return unavailable();
   return out;
  }finally{if(body&&"destroy" in body&&typeof body.destroy==="function")body.destroy();}
 });
}

// Browsers ask for tiny probes and then seek through the same MP4. Only
// deduplicate the verified bytes, never the listing, identity or permission.
// A single private in-memory slot per instance. No refresh on a cache hit.
export function verifiedFragmentSlot(){
 let slot:{key:string;end:number;bytes:Promise<Uint8Array>;timer:ReturnType<typeof setTimeout>}|undefined;
 return async function fragment(media:Media,sd:string,principal:string,obj:RescueObject,until:number){
  const now=Date.now();
  if(!principal||!Number.isSafeInteger(until)||until<=now)return unavailable();
  const key=JSON.stringify([media.accountId,media.bucket,sd,principal,obj.name,obj.etag,obj.size]);
  const end=Math.min(until,now+60000);
  if(slot&&slot.key===key&&slot.end>now)return slot.bytes;
  if(slot)clearTimeout(slot.timer);
  const bytes=readRescueObject(media,sd,obj);
  const clear=()=>{if(slot?.bytes===bytes)slot=undefined;};
  const timer=setTimeout(clear,end-now);
  timer.unref();
  slot={key,end,bytes,timer};
  try{return await bytes;}catch{clearTimeout(timer);clear();return unavailable();}
 };
}
export const verifiedFragment=verifiedFragmentSlot();
