/** Native server-side transport for Rubi's existing private visit generation
 * contract. Explicit server-held configuration only; no default endpoint,
 * URL input, credentials from requests, public signer, or write operations.
 * Uses the same installed AWS SDK as phase2d-shadow-s3.ts, with a separate
 * R2 origin and raw HTTPS response (no fetch decompression or header folding).
 */
import {S3Client,GetObjectCommand} from "@aws-sdk/client-s3";
import {getSignedUrl} from "@aws-sdk/s3-request-presigner";
import {request} from "node:https";
import {verifyRubiVisitObject,indexRubiVisitObject,validatedRubiGet,type ExpectedVisit,type VisitScope,type OpenGet,type RawGet} from "./rubi-visit-r2-contract";
import {respondRubiVisitRange,type AuthorizePlayback,type RubiPlaybackTarget,type OpenRange} from "./rubi-visit-r2-playback";

type R2Config=Readonly<{
 enabled:boolean; accountId:string; bucket:string;
 accessKeyId:string; secretAccessKey:string; scope:readonly VisitScope[];
}>;
const keyPattern=/^visitas\/v1\/[a-f0-9]{64}\.mp4$/;
const conditionPattern=/^"[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}"$/;
function rawGet(url:URL,condition:string,signal:AbortSignal,range?:string):Promise<RawGet>{
 return new Promise((resolve,reject)=>{
  const req=request(url,{method:"GET",agent:false,rejectUnauthorized:true,signal,
   headers:{"If-Match":condition,"Accept-Encoding":"identity","Cache-Control":"no-store",...(range===undefined?{}:{Range:range})}},res=>{
    resolve({status:res.statusCode??0,headers:res.rawHeaders,body:res,close:()=>{res.destroy();req.destroy();}});
   });
  req.once("error",()=>reject(Error("rubi_r2_unavailable")));
  req.end();
 });
}
/** Per-call server-held configuration only. Clients cannot select endpoint,
 * credentials, bucket, object path, origin, or authorization. */
function createTransport(config:R2Config,deadline:AbortSignal,browserWindow=false){
 if(config.enabled!==true||deadline.aborted||!/^([a-f0-9]{32})$/.test(config.accountId)||
   !/^[a-z0-9](?:[a-z0-9-]{1,61})[a-z0-9]$/.test(config.bucket)||
   !config.accessKeyId||!config.secretAccessKey||!Array.isArray(config.scope)||config.scope.length!==2)return null;
 const origin="https://"+config.accountId+".r2.cloudflarestorage.com",bucket=config.bucket;
 const scope=config.scope.map(x=>Object.freeze({...x}));
 const signal=AbortSignal.any([deadline,AbortSignal.timeout(browserWindow?18000:9000)]);
 const client=new S3Client({region:"auto",endpoint:origin,forcePathStyle:true,
  credentials:{accessKeyId:config.accessKeyId,secretAccessKey:config.secretAccessKey},
  maxAttempts:1,requestChecksumCalculation:"WHEN_REQUIRED",responseChecksumValidation:"WHEN_REQUIRED"});
 async function get(key:string,condition:string,active:AbortSignal,range?:string){
   if(active.aborted||!keyPattern.test(key)||!conditionPattern.test(condition)||
      (range!==undefined&&!/^bytes=[0-9]{1,9}-[0-9]{1,9}$/.test(range)))
     throw Error("rubi_r2_request_invalid");
   const signed=await getSignedUrl(client,new GetObjectCommand({Bucket:bucket,Key:key,IfMatch:condition,
      ...(range===undefined?{}:{Range:range})}),
      {expiresIn:10,signableHeaders:new Set(range===undefined?["if-match"]:["if-match","range"])});
   if(active.aborted)throw Error("rubi_r2_request_expired");
   const u=validatedRubiGet(signed,origin,bucket,key,range!==undefined);
   return rawGet(u,condition,active,range);
 }
 const open:OpenGet=(key,condition,active)=>get(key,condition,active);
 const openRange:OpenRange=(key,condition,range,active)=>get(key,condition,active,range);
 return {scope,signal,open,openRange,close:()=>client.destroy()};
}
/** Storage verification only, no receipt or permission. */
export async function checkRubiVisitStorage(config:R2Config,expected:ExpectedVisit,deadline:AbortSignal):Promise<boolean>{
 const transport=createTransport(config,deadline);
 if(!transport)return false;
 try{return await verifyRubiVisitObject(transport.scope,expected,transport.open,transport.signal);}
 catch{return false;}finally{transport.close();}
}
/** Native private playback boundary for future route integration. The caller
 * resolves authenticated principal and live catalog authority for BOTH
 * cameras. Do not substitute a fiscal sale clip ID for a visit reference.
 * No redirect, URL, credential, or authorization is emitted.
 */
export async function serveRubiVisitPlayback(config:R2Config,target:RubiPlaybackTarget,request:Request,
 authorize:AuthorizePlayback,browserWindow=false):Promise<Response>{
 const gone=()=>new Response(null,{status:404,headers:{"Cache-Control":"private, no-store, max-age=0",
   "Vary":"Authorization, Cookie","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","Content-Length":"0"}});
 let transport:ReturnType<typeof createTransport>=null;
 try{
   transport=createTransport(config,request.signal,browserWindow);
   if(!transport)return gone();
   return await respondRubiVisitRange({enabled:true,target,scope:transport.scope,method:request.method,headers:request.headers,browserWindow},
     authorize,transport.openRange,transport.signal);
 }catch{return gone();}finally{transport?.close();}
}

/** Same conditional full-object transport produces the immutable index used
 * by the private catalog. Not an acceptance or source-removal receipt. */
export async function indexRubiVisitStorage(config:R2Config,expected:ExpectedVisit,deadline:AbortSignal):Promise<readonly string[]|null>{
 const transport=createTransport(config,deadline);
 if(!transport)return null;
 try{return await indexRubiVisitObject(transport.scope,expected,transport.open,transport.signal);}
 catch{return null;}finally{transport.close();}
}
