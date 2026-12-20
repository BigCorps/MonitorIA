import {createHash} from "node:crypto";
const MAX_VIDEO=16*1024*1024; // Restrict this one pilot; no general media queue.
const UUID="[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}";
const PATH=new RegExp("^/storage/v1/s3/pdv-sale-clips/"+UUID+"/"+UUID+"/"+UUID+"\\.mp4$");
const ETAG=/^"[a-fA-F0-9]{32}(-[0-9]+)?"$/,HASH=/^[a-f0-9]{64}$/;
const digest=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex");
async function bounded(res:Response,max:number,exact?:number):Promise<Buffer>{
 const len=res.headers.get("content-length");
 if(len!==null&&(!/^\d{1,9}$/.test(len)||Number(len)>max||exact!==undefined&&Number(len)!==exact))throw Error("invalid_size");
 if(!res.body)throw Error("missing_body");
 const chunks:Uint8Array[]=[];let total=0;const reader=res.body.getReader();
 try{
  for(;;){const {done,value}=await reader.read();if(done)break;total+=value.length;
   if(total>max)throw Error("size_limit");chunks.push(value);}
  if(exact!==undefined&&exact!==total)throw Error("wrong_size");
  return Buffer.concat(chunks,total);
 }catch(e){void reader.cancel().catch(()=>{});throw e;}finally{reader.releaseLock();}
}
/** The same exact origin, path, ETag, expiry, bounded download and SHA-256
 * guard used by the homologated shadow worker. Never accepts user URLs. */
export async function downloadVerifiedPhase2dVideo(g:{url:string;expiresAt:string;byteSize:number;sha256:string;etag:string},fetcher:typeof fetch,clock:()=>number=Date.now,beforeDownload:()=>void=()=>{}):Promise<Buffer>{
 if(!Number.isSafeInteger(g.byteSize)||g.byteSize<10000||g.byteSize>MAX_VIDEO||!HASH.test(g.sha256)||!ETAG.test(g.etag))throw Error("grant_rejected");
  const until=Date.parse(g.expiresAt),u=new URL(g.url),params=u.searchParams;
  const signingTime=params.get("X-Amz-Date")??"";
  const match=/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(signingTime);
  const signedAt=match?Date.parse(match[1]+"-"+match[2]+"-"+match[3]+"T"+match[4]+":"+match[5]+":"+match[6]+"Z"):NaN;
  const names=[...params.keys()],allow=new Set(["X-Amz-Algorithm","X-Amz-Credential","X-Amz-Date","X-Amz-Expires","X-Amz-SignedHeaders","X-Amz-Signature","X-Amz-Content-Sha256","x-id"]);
  if(u.href!==g.url||u.origin!=="https://xwejfayeackbrilipgrj.storage.supabase.co"||!PATH.test(u.pathname)||u.username||u.password||u.hash||
   names.some(n=>!allow.has(n))||new Set(names).size!==names.length||
   params.get("X-Amz-Algorithm")!=="AWS4-HMAC-SHA256"||params.get("X-Amz-SignedHeaders")!=="host;if-match"||
   !HASH.test(params.get("X-Amz-Signature")??"")||!params.get("X-Amz-Credential")||
   !/^[1-9][0-9]?$/.test(params.get("X-Amz-Expires")??"")||Number(params.get("X-Amz-Expires"))>60||
   params.has("x-id")&&params.get("x-id")!=="GetObject"||
   params.has("X-Amz-Content-Sha256")&&params.get("X-Amz-Content-Sha256")!=="UNSIGNED-PAYLOAD"||
   signedAt+Number(params.get("X-Amz-Expires"))*1000!==until||!(until>clock()&&until<=clock()+60000))throw Error("destination_rejected");
  beforeDownload();
  const response=await fetcher(g.url,{method:"GET",headers:{"If-Match":g.etag,"Accept-Encoding":"identity"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(Math.max(1,Math.min(20000,until-clock())))});
  if(response.status!==200||response.redirected||response.headers.get("etag")!==g.etag||
   response.headers.get("content-type")?.split(";")[0]?.trim()!=="video/mp4"||
   (response.headers.has("content-encoding")&&response.headers.get("content-encoding")!=="identity"))throw Error("media_rejected");
  const video=await bounded(response,MAX_VIDEO,g.byteSize);
  if(digest(video)!==g.sha256){video.fill(0);throw Error("media_hash");}
  return video;
}

