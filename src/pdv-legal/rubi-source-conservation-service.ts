import "server-only";
import {GetObjectCommand,S3Client} from "@aws-sdk/client-s3";
import {rubiPublicationConfig} from "./rubi-pair-publication-service";
import {rubiLiveCaptureScope} from "./rubi-visit-live-scope";
import {rubiSourcePlan,conserveRubiSource,SOURCE_MAX,type SourceRequest,type SourcePlan} from "./rubi-source-conservation";
import {openRubiSourceReceiptStore} from "./rubi-visit-r2-catalog-store";
type Grant=Parameters<typeof rubiPublicationConfig>[0]&{captureEndsAt:string};
/** Additional explicit opt-in, no changes to the five-role profile shape.
 * Only the previously configured Rubi daily capability can use this. */
export async function handleRubiSourceConservation(grant:Grant,from:string,v:SourceRequest,etag:string|undefined,outer:AbortSignal){
 if(process.env.MONITORIA_RUBI_SOURCE_CONSERVATION_ENABLED!=="true")return null;
 const c=rubiPublicationConfig(grant);if(!c)return null;
 const p=rubiSourcePlan(c.scopeDigest,v,Date.parse(from),Date.parse(grant.captureEndsAt),Date.now());if(!p)return null;
 const signal=AbortSignal.any([outer,AbortSignal.timeout(50000)]);
 const live=async()=>!signal.aborted&&!!await rubiLiveCaptureScope(c.config.scope,c.config.bindings,p.firstCloseMs,signal);
 if(!await live())return null;
 // Public verification material is returned only to the already authorized
 // daily capability. The VM pins this key against its configured scope; the
 // private signing key never leaves the backend.
 if(etag===undefined)return {kind:"source_prepare" as const,key:p.key,scopeDigest:p.scopeDigest,
   authorityPublicKeySpkiHex:Buffer.from(c.config.authorityPublicKeySpki).toString("hex"),sourceRelease:false as const};
 const media=c.config.media;
 const client=new S3Client({region:"auto",endpoint:"https://"+media.accountId+".r2.cloudflarestorage.com",forcePathStyle:true,
   credentials:{accessKeyId:media.accessKeyId,secretAccessKey:media.secretAccessKey},maxAttempts:1,
   requestChecksumCalculation:"WHEN_REQUIRED",responseChecksumValidation:"WHEN_REQUIRED"});
 const writer=openRubiSourceReceiptStore(c.authority,signal,true),
  reader=openRubiSourceReceiptStore(c.config.authority,signal);
 try{
  if(!writer||!reader)return null;
  const read=async(plan:SourcePlan,t:string,s:AbortSignal)=>{
   if(plan!==p||!/^[a-f0-9]{32}$/.test(t)||s.aborted)return null;
   const r=await client.send(new GetObjectCommand({Bucket:media.bucket,Key:p.key,IfMatch:'"'+t+'"'}),{abortSignal:s});
   const stream=r.Body;
   try{
    if(r.$metadata.httpStatusCode!==200||r.ETag!=='"'+t+'"'||r.ContentType!=="application/octet-stream"||
     r.ContentEncoding||r.ContentRange||r.DeleteMarker||r.ContentLength!==p.byteSize||p.byteSize>SOURCE_MAX||
     !stream||!(Symbol.asyncIterator in stream))return null;
    const parts:Buffer[]=[];let n=0;
    for await(const chunk of stream as AsyncIterable<Uint8Array>){
     if(s.aborted||!(chunk instanceof Uint8Array)||(n+=chunk.length)>p.byteSize)return null;
     parts.push(Buffer.from(chunk));
    }
    return !s.aborted&&n===p.byteSize?Buffer.concat(parts,n):null;
   }finally{if(stream&&"destroy" in stream&&typeof stream.destroy==="function")stream.destroy();}
  };
  return await conserveRubiSource(p,etag,c.key,c.config.authorityPublicKeySpki,read,
   {read:reader.store.read,cas:writer.store.cas},live,signal);
 }catch{return null;}finally{client.destroy();writer?.close();reader?.close();}
}
