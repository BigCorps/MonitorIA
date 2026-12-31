/** Private VM transport only. No URL, key or bucket from HTTP or from the phone. */
import {S3Client,PutObjectCommand,GetObjectCommand,HeadObjectCommand} from "@aws-sdk/client-s3";
import {SOURCE_MAX,type SourcePlan} from "../../src/pdv-legal/rubi-source-conservation";

export type R2Settings={accountId:string;bucket:string;accessKeyId:string;secretAccessKey:string};
export type ObjectRef=Pick<SourcePlan,"key"|"byteSize">;
export interface ArchivePort {
  create(ref:ObjectRef,body:Buffer):Promise<string>;
  get(ref:ObjectRef,etag:string):Promise<Buffer>;
  current(ref:ObjectRef,etag:string):Promise<boolean>;
}
const quoted=/^"[a-zA-Z0-9][A-Za-z0-9_.:-]{0,199}"$/;
function check(condition:unknown):asserts condition {
  if(!condition)throw Error("archive_transport");
}
export function validR2(r:R2Settings,host:string) {
  return r && typeof r.accountId==="string" && /^[a-f0-9]{32}$/.test(r.accountId) &&
    host===r.accountId+".r2.cloudflarestorage.com" &&
    typeof r.bucket==="string" && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(r.bucket) &&
    [r.accessKeyId,r.secretAccessKey].every(x=>typeof x==="string" && /^[!-~]{16,256}$/.test(x));
}
export function r2Archive(r:R2Settings,host:string,scope:string):ArchivePort & {close():void} {
  check(validR2(r,host) && /^[a-f0-9]{64}$/.test(scope));
  const s3=new S3Client({region:"auto",endpoint:"https://"+host,forcePathStyle:true,
    credentials:{accessKeyId:r.accessKeyId,secretAccessKey:r.secretAccessKey},maxAttempts:1,
    requestChecksumCalculation:"WHEN_REQUIRED",responseChecksumValidation:"WHEN_REQUIRED"});
  function target(ref:ObjectRef){
    check(ref.key.startsWith("origens/v1/"+scope+"/") &&
      /^origens\/v1\/[a-f0-9]{64}\/[a-f0-9]{64}\.rbs$/.test(ref.key) &&
      Number.isSafeInteger(ref.byteSize) && ref.byteSize>12 && ref.byteSize<=SOURCE_MAX);
    return {Bucket:r.bucket,Key:ref.key};
  }
  const deadline=()=>({abortSignal:AbortSignal.timeout(18000)});
  return {
    close:()=>s3.destroy(),
    async create(ref,body){
      const obj=target(ref);
      check(body.length===ref.byteSize);
      try{
        const put=await s3.send(new PutObjectCommand({...obj,IfNoneMatch:"*",Body:body,
          ContentLength:body.length,ContentType:"application/octet-stream",CacheControl:"private, no-store"}),deadline());
        check(put.ETag && quoted.test(put.ETag));
        return put.ETag;
      }catch(e){
        // Retry of the identical immutable key after a lost acknowledgement.
        // A 412 alone is never a receipt. The caller always reads and verifies every byte.
        if((e as {$metadata?:{httpStatusCode?:number}})?.$metadata?.httpStatusCode!==412)throw e;
        const h=await s3.send(new HeadObjectCommand(obj),deadline());
        check(h.ContentLength===ref.byteSize && h.ETag && quoted.test(h.ETag));
        return h.ETag;
      }
    },
    async get(ref,etag){
      check(quoted.test(etag));
      const options=deadline();
      const row=await s3.send(new GetObjectCommand({...target(ref),IfMatch:etag}),options);
      const stream=row.Body as import("node:stream").Readable|undefined;
      check(stream && typeof stream.destroy==="function");
      const cancel=()=>stream.destroy(Error("archive_timeout"));
      options.abortSignal.addEventListener("abort",cancel,{once:true});
      try{
        check(!options.abortSignal.aborted && row.ETag===etag && row.ContentLength===ref.byteSize &&
          row.$metadata.httpStatusCode===200 && !row.ContentRange && !row.ContentEncoding);
        const data=Buffer.alloc(ref.byteSize);
        let offset=0;
        for await(const b of stream){
          check(Buffer.isBuffer(b) && offset+b.length<=data.length);
          b.copy(data,offset); offset+=b.length;
        }
        check(offset===data.length && !options.abortSignal.aborted);
        return data;
      }finally{ options.abortSignal.removeEventListener("abort",cancel); stream.destroy(); }
    },
    async current(ref,etag){
      check(quoted.test(etag));
      const row=await s3.send(new HeadObjectCommand({...target(ref),IfMatch:etag}),deadline());
      return row.ETag===etag && row.ContentLength===ref.byteSize && !row.ContentEncoding;
    }
  };
}
