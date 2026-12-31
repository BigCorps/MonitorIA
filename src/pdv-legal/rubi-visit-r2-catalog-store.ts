/** Durable conditional catalog object storage, restricted to the one private
 * Rubi namespace. No listing, source deletion, signer URL or automatic retry.
 * Requires a distinct explicitly authorized server profile. */
import {GetObjectCommand,PutObjectCommand,S3Client} from "@aws-sdk/client-s3";
import type {CatalogStore} from "./rubi-visit-catalog";
const CATALOG=/^visitas\/catalogo\/v1\/[a-f0-9]{64}\.json$/,AUTHORITY=/^visitas\/autoridade\/v1\/[a-f0-9]{64}\.json$/,TAG=/^"[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}"$/;
const ASSOCIATION=/^visitas\/associacoes\/v1\/[a-f0-9]{64}\.json$/;
const MAX=512*1024;
type StoreProfile={enabled:boolean;accountId:string;bucket:string;accessKeyId:string;secretAccessKey:string};
function openStore(config:StoreProfile,deadline:AbortSignal,namespace:RegExp,write:boolean){
 if(config.enabled!==true||deadline.aborted||!(/^[a-f0-9]{32}$/).test(config.accountId)||
  !(/^[a-z0-9](?:[a-z0-9-]{1,61})[a-z0-9]$/).test(config.bucket)||!config.accessKeyId||!config.secretAccessKey)return null;
 const bucket=config.bucket,client=new S3Client({region:"auto",endpoint:"https://"+config.accountId+".r2.cloudflarestorage.com",
  forcePathStyle:true,credentials:{accessKeyId:config.accessKeyId,secretAccessKey:config.secretAccessKey},
  maxAttempts:1,requestChecksumCalculation:"WHEN_REQUIRED",responseChecksumValidation:"WHEN_REQUIRED"});
 const active=(key:string,signal:AbortSignal)=>{
  if(!namespace.test(key))throw Error("rubi_catalog_unavailable");
  const selected=AbortSignal.any([deadline,signal,AbortSignal.timeout(9000)]);
  if(selected.aborted)throw Error("rubi_catalog_unavailable");return selected;
 };
 const status=(e:unknown)=>typeof e==="object"&&e!==null?(e as {$metadata?:{httpStatusCode?:number}}).$metadata?.httpStatusCode:undefined;
 const store:CatalogStore={
  async read(key,signal){
   const abortSignal=active(key,signal);
   try{
    const r=await client.send(new GetObjectCommand({Bucket:bucket,Key:key,ResponseCacheControl:"no-store"}),{abortSignal});
    const stream=r.Body;
    try{
     if(r.$metadata.httpStatusCode!==200||!r.ETag||!TAG.test(r.ETag)||r.ContentType!=="application/json"||
      r.ContentEncoding||r.DeleteMarker||!Number.isSafeInteger(r.ContentLength)||r.ContentLength! <= 0||r.ContentLength! > MAX||
      !stream||!(Symbol.asyncIterator in stream))throw Error("rubi_catalog_unavailable");
     const parts:Buffer[]=[];let n=0;
     for await(const chunk of stream as AsyncIterable<Uint8Array>){
      if(abortSignal.aborted||!(chunk instanceof Uint8Array)||(n+=chunk.length)>r.ContentLength!)throw Error("rubi_catalog_unavailable");
      parts.push(Buffer.from(chunk));
     }
     if(abortSignal.aborted||n!==r.ContentLength)throw Error("rubi_catalog_unavailable");
     return {etag:r.ETag,body:new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(parts,n))};
    }finally{if(stream&&"destroy" in stream&&typeof stream.destroy==="function")stream.destroy();}
   }catch(e){
    // Only explicit NoSuchKey counts as absence; 403, bucket missing, transport
    // failures and ambiguous 404 do not allow create.
    if(!abortSignal.aborted&&status(e)===404&&e instanceof Error&&e.name==="NoSuchKey")return null;
    throw Error("rubi_catalog_unavailable");
   }
  },
  async cas(key,previous,body,signal){
   if(!write)throw Error("rubi_catalog_unavailable");
   const abortSignal=active(key,signal),payload=Buffer.from(body,"utf8");
   if(previous!==null&&!TAG.test(previous)||payload.length<=0||payload.length>MAX)throw Error("rubi_catalog_unavailable");
   try{
    const r=await client.send(new PutObjectCommand({Bucket:bucket,Key:key,ContentType:"application/json",
     CacheControl:"private, no-store",Body:payload,ContentLength:payload.length,
     ...(previous===null?{IfNoneMatch:"*"}:{IfMatch:previous})}),{abortSignal});
    if(abortSignal.aborted||r.$metadata.httpStatusCode!==200||!r.ETag||!TAG.test(r.ETag))throw Error("rubi_catalog_unavailable");
    return true;
   }catch(e){if(!abortSignal.aborted&&status(e)===412)return false;throw Error("rubi_catalog_unavailable");}
  }
 };
 return {store,close:()=>client.destroy()};
}

export function openRubiCatalogStore(config:StoreProfile,deadline:AbortSignal,write=true){
 return openStore(config,deadline,CATALOG,write===true);
}
/** The web resolver is read-only; only the separated internal import path can
 * select write=true. Neither one accepts arbitrary object names. */
export function openRubiAuthorityStore(config:StoreProfile,deadline:AbortSignal,write=false){
 return openStore(config,deadline,AUTHORITY,write===true);
}

/** Separate signed fiscal association namespace. Ordinary reader is read-only;
 * the explicitly provisioned publisher alone selects write=true. */
export function openRubiAssociationStore(config:StoreProfile,deadline:AbortSignal,write=false){
 return openStore(config,deadline,ASSOCIATION,write===true);
}

/** Only independently authenticated raw source escrow receipts. */
export function openRubiSourceReceiptStore(config:StoreProfile,deadline:AbortSignal,write=false){
 return openStore(config,deadline,/^origens\/recibos\/v1\/[a-f0-9]{64}\.json$/,write===true);
}

/** Private immutable, unverified observer records, never authority decisions. */
export function openRubiObservationStore(config:StoreProfile,deadline:AbortSignal,write=false){
 return openStore(config,deadline,/^visitas\/observacoes\/v1\/[a-f0-9]{64}\/[a-f0-9]{64}\.json$/,write===true);
}

/** Separate immutable metadata. A product estimate cannot replace an observation. */
export function openRubiProductStore(config:StoreProfile,deadline:AbortSignal,write=false){
 return openStore(config,deadline,/^visitas\/produtos\/v1\/[a-f0-9]{64}\/[a-f0-9]{64}\.json$/,write===true);
}
