import {createHash,createHmac,timingSafeEqual} from "node:crypto";
import {z} from "zod";
import {authenticatePhase2d,validWindow,reply,type Phase2dEnv} from "./phase2d-synthetic-http";
import {PHASE2D_S3_BASE64,PHASE2D_S3_SHA,PHASE2D_S3_SIZE} from "./phase2d-s3-synthetic-contract";
import {CONDITIONAL_PATH,CONDITIONAL_ORIGIN,CONDITIONAL_RUN,CONDITIONAL_STORAGE_ORIGIN,CONDITIONAL_BASE,CONDITIONAL_BUCKET,conditionalSyntheticKey,conditionalSigningMessage} from "./phase2d-s3-conditional-contract";
import {signConditionalSyntheticGet} from "./phase2d-shadow-s3";

const action=z.discriminatedUnion("action",[
 z.object({action:z.literal("prove")}).strict(),
 z.object({action:z.literal("cleanup"),run:z.string().regex(CONDITIONAL_RUN),notBefore:z.number().int().safe().positive(),receipt:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),
]);
const digest=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
const etag=/^"[a-fA-F0-9]{32}(-[0-9]+)?"$/;
const STOP=new Set([400,401,403]);
const cleanupProof=(secret:string,run:string,notBefore:number)=>createHmac("sha256",createHmac("sha256",secret).update("monitoria-2d-if-match-cleanup-v1").digest()).update(JSON.stringify([run,notBefore])).digest("hex");
export type ConditionalStore={
 create:(run:string,bytes:Buffer)=>Promise<boolean>;
 replaceOwned:(run:string,bytes:Buffer)=>Promise<boolean>;
 removeOwned:(run:string)=>Promise<boolean>;
};
type Options={clock?:()=>number;fetch?:typeof fetch;signer?:typeof signConditionalSyntheticGet};
type GetResult={status:number;etag:string|null;cache:string;body:Buffer;mime:string|null;encoding:string|null};
/** Fixed synthetic-only proof. Isolated env, nonce-derived path, no customer
 * IDs/keys/URLs/bytes from the caller. URLs never leave the backend. */
export async function handlePhase2dConditional(request:Request,env:Phase2dEnv,storage:()=>ConditionalStore,options:Options={}):Promise<Response>{
 const clock=options.clock??Date.now,fetcher=options.fetch??fetch,signer=options.signer??signConditionalSyntheticGet;
 const url=new URL(request.url);
 if(env.VERCEL_ENV!=="production"||url.origin!==CONDITIONAL_ORIGIN)return reply("disabled",404);
 const accessKeyId=env.MONITORIA_2D_S3_ACCESS_KEY_ID,secretAccessKey=env.MONITORIA_2D_S3_SECRET_ACCESS_KEY;
 if(!accessKeyId||!secretAccessKey)return reply("disabled",404);
 // Reuse the verifier but the old synthetic gate stays disabled in production.
 const authEnv:Phase2dEnv={
  MONITORIA_2D_SYNTHETIC_ENABLED:env.MONITORIA_2D_CONDITIONAL_ENABLED,
  MONITORIA_2D_SYNTHETIC_NOT_BEFORE:env.MONITORIA_2D_CONDITIONAL_NOT_BEFORE,
  MONITORIA_2D_SYNTHETIC_UNTIL:env.MONITORIA_2D_CONDITIONAL_UNTIL,
  MONITORIA_2D_SYNTHETIC_PUBLIC_KEY:env.MONITORIA_2D_SYNTHETIC_PUBLIC_KEY,
 };
 const start=Date.parse(authEnv.MONITORIA_2D_SYNTHETIC_NOT_BEFORE??""),end=Date.parse(authEnv.MONITORIA_2D_SYNTHETIC_UNTIL??"");
 if(!validWindow(authEnv,clock())||!(end-start<=15*60000))return reply("disabled",404);
 const auth=await authenticatePhase2d(request,authEnv,clock,CONDITIONAL_PATH,conditionalSigningMessage);
 if(auth instanceof Response)return auth;
 const parsed=action.safeParse(auth.body);
 if(!parsed.success)return reply("invalid_action",400);
 if(parsed.data.action==="cleanup"){
  const {run,notBefore,receipt}=parsed.data;
  if(notBefore!==Number(run.slice(-13))+65000||clock()<notBefore||!timingSafeEqual(Buffer.from(receipt,"hex"),Buffer.from(cleanupProof(secretAccessKey,run,notBefore),"hex")))return reply("cleanup_not_authorized",403);
  try{return await storage().removeOwned(run)?reply("SYNTHETIC_CONDITIONAL_CLEANUP_OK",200,{requestId:auth.requestId}):reply("cleanup_failed",503);}catch{return reply("cleanup_failed",503);}
 }
 const canIssue=()=>validWindow(authEnv,clock())&&Math.abs(Number(auth.timestamp)-clock())<=60000&&end-clock()>30000;
 if(!canIssue()||end-clock()<90000)return reply("window_closed",403);
 const initial=Buffer.from(PHASE2D_S3_BASE64,"base64");
 if(initial.length!==PHASE2D_S3_SIZE||digest(initial)!==PHASE2D_S3_SHA)return reply("fixture_invalid",503);
 // Append a valid, 12-byte synthetic MP4 free box to produce a distinct object.
 const changed=Buffer.concat([initial,Buffer.from([0,0,0,12,102,114,101,101,0,0,0,1])]);
 const run=auth.requestId+"-"+auth.timestamp;
 let store:ConditionalStore,created=false,cleaned=false,stage="create",failure:string|null=null,gets=0,writes=0;
 const statuses:Record<string,number>={};
 const cache:Record<string,string>={};
 const issue=async(condition:string|null)=>{
  if(!canIssue())throw Error("window_closed");
  const ttl=Math.min(60,Math.floor((end-clock()-5000)/1000));
  if(ttl<25)throw Error("window_closed");
  const at=new Date(Math.floor(clock()/1000)*1000);
  const raw=await signer({accessKeyId,secretAccessKey},run,at,ttl,condition);
  const signed=new URL(raw),p=signed.searchParams,names=[...p.keys()];
  const allowed=new Set(["X-Amz-Algorithm","X-Amz-Credential","X-Amz-Date","X-Amz-Expires","X-Amz-SignedHeaders","X-Amz-Signature","X-Amz-Content-Sha256","x-id"]);
  if(signed.href!==raw||signed.origin!==CONDITIONAL_STORAGE_ORIGIN||signed.pathname!==CONDITIONAL_BASE+"/"+CONDITIONAL_BUCKET+"/"+conditionalSyntheticKey(run)||signed.username||signed.password||signed.hash||
   names.some(n=>!allowed.has(n))||new Set(names).size!==names.length||p.get("X-Amz-Algorithm")!=="AWS4-HMAC-SHA256"||
   p.get("X-Amz-Date")!==at.toISOString().replace(/[-:]/g,"").replace(/\.\d{3}Z$/,"Z")||p.get("X-Amz-Expires")!==String(ttl)||p.get("X-Amz-SignedHeaders")!==(condition===null?"host":"host;if-match")||
   !/^[a-f0-9]{64}$/.test(p.get("X-Amz-Signature")??"")||!p.get("X-Amz-Credential"))throw Error("invalid_destination");
  return {raw,until:at.getTime()+ttl*1000};
 };
 async function get(label:string,signed:{raw:string;until:number},condition?:string):Promise<GetResult>{
  if(!canIssue()||clock()>=signed.until-3000)throw Error("window_closed");
  gets++;
  const r=await fetcher(signed.raw,{method:"GET",headers:{...(condition===undefined?{}:{"If-Match":condition}),"Accept-Encoding":"identity"},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(3000)});
  statuses[label]=r.status;
  const cached=r.headers.get("cf-cache-status")??r.headers.get("x-cache")??"not-reported";
  cache[label]=/^[a-zA-Z0-9 _-]{1,30}$/.test(cached)?cached:"unrecognized";
  if(r.redirected||/\b(?:HIT|STALE|REVALIDATED|UPDATING)\b/i.test(cached))throw Error("unexpected_cache");
  const reader=r.body?.getReader();if(!reader)throw Error("missing_body");
  let size=0;const parts:Uint8Array[]=[];
  try{for(;;){const x=await reader.read();if(x.done)break;size+=x.value.length;if(size>32768)throw Error("response_limit");parts.push(x.value);}}catch(e){void reader.cancel().catch(()=>{});throw e;}finally{reader.releaseLock();}
  return {status:r.status,etag:r.headers.get("etag"),body:Buffer.concat(parts,size),cache:cache[label]!,mime:r.headers.get("content-type"),encoding:r.headers.get("content-encoding")};
 }
 const verify=(r:GetResult,expected:Buffer)=>r.status===200&&r.mime?.split(";")[0]?.trim()==="video/mp4"&&(r.encoding===null||r.encoding==="identity")&&r.etag!==null&&etag.test(r.etag)&&r.body.length===expected.length&&digest(r.body)===digest(expected);
 const rejected=(r:GetResult)=>STOP.has(r.status)&&!r.body.equals(initial)&&!r.body.equals(changed);
 try{
  store=storage();
  if(!await store.create(run,initial))return reply("fixture_not_created",409,{requestId:auth.requestId,syntheticRun:run,creationUnconfirmed:true,customerReads:0,customerWrites:0});
  created=true;writes++;
  stage="initial";const first=await get("initial",await issue(null));if(!verify(first,initial)||!first.etag)throw Error("initial_integrity");
  const match=first.etag,old=await issue(match);
  stage="matching";const correct=await get("matching",old,match);
  if(!verify(correct,initial)||correct.etag!==match)throw Error("matching_integrity");
  stage="missing";if(!rejected(await get("missing",old)))throw Error("missing_header_not_rejected");
  stage="tampered";const wrong='"'+(match[1]==="0"?"1":"0")+match.slice(2);
  if(!rejected(await get("tampered",old,wrong)))throw Error("wrong_header_not_rejected");
  stage="overwrite";if(!canIssue()||!await store.replaceOwned(run,changed))throw Error("synthetic_replace_failed");
  writes++;
  // Old signature is still valid, and header is unchanged. A 412 is required;
  // 403/404/expiration is NOT evidence of the object's conditional semantics.
  stage="stale";const stale=await get("stale",old,match);
  if(stale.status!==412||stale.body.equals(initial)||stale.body.equals(changed))throw Error("stale_etag_not_rejected");
  stage="new_object";const newer=await get("new_object",await issue(null));
  if(!verify(newer,changed)||!newer.etag||newer.etag===match)throw Error("new_object_integrity");
  stage="new_matching";const fresh=await get("new_matching",await issue(newer.etag),newer.etag);
  if(!verify(fresh,changed)||fresh.etag!==newer.etag)throw Error("new_condition_integrity");
  stage="verified";
 }catch{failure=stage;}
 finally{
  if(created){
   try{cleaned=await store!.removeOwned(run);if(cleaned)writes++;}catch{cleaned=false;}
  }
 }
 if(!cleaned&&created)failure=failure??"cleanup";
 return reply(failure?"SYNTHETIC_CONDITIONAL_FAILED":"SYNTHETIC_CONDITIONAL_PASSED",failure?503:200,{
  requestId:auth.requestId,failure,stage,statuses,cache,storageGets:gets,syntheticWrites:writes,
  customerReads:0,customerWrites:0,cleanup:created?(cleaned?"OK":"RETRY_REQUIRED"):"NOT_CREATED",
  ...(created&&!cleaned?{cleanupRequest:{action:"cleanup",run,notBefore:Number(auth.timestamp)+65000,receipt:cleanupProof(secretAccessKey,run,Number(auth.timestamp)+65000)}}:{}),
  ...(!created?{syntheticRun:run,creationUnconfirmed:true}:{}),
 });
}
