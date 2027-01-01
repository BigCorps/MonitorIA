import {createHash,randomUUID} from "node:crypto";
import {NextResponse} from "next/server";
import {z} from "zod";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {loadLocalPdvCaptureGrantsStrict} from "@/src/pdv/local-receipt-clip-queue";
import {buildPrivateCaptureLease,privateCaptureLeaseOptIn,type CaptureLeaseScope} from "@/src/lib/private-capture-lease";
import {consumeRateLimit,rateLimitHeaders,type RateLimitResult} from "@/src/lib/rate-limit";
import {planOniiArchiveWindows,ONII_SHARED_CONTEXT_CODE,ONII_SHARED_CONTEXT_SUMMARY} from "@/src/pdv/onii-archive-plan";
import {oniiClosedArchiveDays,oniiDayWindow,validOniiDay} from "@/src/pdv/onii-daily-archive";
import {handleRubiPairPublication,rubiPublicationConfig} from "@/src/pdv-legal/rubi-pair-publication-service";
import {handleRubiSourceConservation} from "@/src/pdv-legal/rubi-source-conservation-service";
import {handleRubiObservationIngest,rubiObservationEnabled} from "@/src/pdv-legal/rubi-observation-ingest";
import {listRubiPeriodReviewJobs,handleRubiPeriodReviewPair,periodReviewEnabled} from "@/src/pdv-legal/rubi-period-review-service";
import {handleRubiProduct} from "@/src/pdv-legal/rubi-product-ingest";
import {PRODUCT_MAX} from "@/src/pdv-legal/rubi-product-review";
import {OBSERVATION_MAX} from "@/src/pdv-legal/rubi-observation-wire";
export const maxDuration=90;
export const runtime="nodejs";
export const dynamic="force-dynamic";
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
class OniiRateLimited extends Error{
 constructor(readonly limit:RateLimitResult){super("rate_limited");}
}
function scopeFailure(error:unknown){
 if(error instanceof OniiRateLimited)return NextResponse.json({ok:false,error:"rate_limited"},{status:429,
  headers:{"Cache-Control":"private, no-store",...rateLimitHeaders(error.limit)}});
 // No cached grant, no fallback access, and no media or job information.
 return NextResponse.json({ok:false,error:"unavailable"},{status:503,
  headers:{"Cache-Control":"private, no-store","Retry-After":"30"}});
}
const tokenConfig=z.object({keyHash:z.string().regex(/^[0-9a-f]{64}$/),day:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),expiresAt:z.string().datetime({offset:true}),cameraId:z.string().uuid()}).strict();
const archiveConfig=z.object({version:z.literal(1),keyHash:z.string().regex(/^[0-9a-f]{64}$/),firstDay:z.string().refine(validOniiDay),cameraId:z.string().uuid()}).strict();
const saleId=z.string().regex(/^[a-f0-9]{24}$/i);
const pairClip=z.object({sha256:z.string().regex(/^[a-f0-9]{64}$/),byteSize:z.number().int().min(10000).max(100*1024*1024),durationSeconds:z.number().min(137).max(143)}).strict();
const pairComplete=pairClip.extend({etag:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/)}).strict();
const periodClip=pairClip.extend({byteSize:z.number().int().min(10000).max(68*1024*1024),durationSeconds:z.number().min(7).max(483)}).strict();
const periodComplete=periodClip.extend({etag:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/)}).strict();
const periodIdentifier={part:z.number().int().min(0).max(449).optional(),sessionId:z.string().uuid(),revision:z.string().regex(/^[a-f0-9]{64}$/)};
const source=z.object({role:z.enum(["GERAL","CAIXA"]),sha256:z.string().regex(/^[a-f0-9]{64}$/),
 byteSize:z.number().int().min(13).max(8*1024*1024),firstCloseMs:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
 lastCloseMs:z.number().int().positive().max(Number.MAX_SAFE_INTEGER)}).strict();
const action=z.discriminatedUnion("action",[
 z.object({action:z.literal("rubi_source_prepare"),source}).strict(),
 z.object({action:z.literal("rubi_source_confirm"),source,etag:z.string().regex(/^[a-f0-9]{32}$/)}).strict(),
 z.object({action:z.literal("rubi_period_prepare"),...periodIdentifier,clips:z.tuple([periodClip,periodClip])}).strict(),
 z.object({action:z.literal("rubi_period_publish"),...periodIdentifier,clips:z.tuple([periodComplete,periodComplete])}).strict(),
 z.object({action:z.literal("claim"),saleId}).strict(),
 z.object({action:z.literal("rubi_pair_prepare"),saleId,clips:z.tuple([pairClip,pairClip])}).strict(),
 z.object({action:z.literal("rubi_pair_publish"),saleId,clips:z.tuple([pairComplete,pairComplete])}).strict(),
 z.object({action:z.literal("complete"),saleId,claimToken:z.string().uuid(),sha256:z.string().regex(/^[a-f0-9]{64}$/),byteSize:z.number().int().min(10000).max(100*1024*1024),durationSeconds:z.number().min(130).max(150)}).strict()
]);
/** Dedicated capability, not an Agent or user credential. Online authorization
 * always revalidates the existing camera entitlement and exact module binding. */
async function scope(request:Request){
 const url=new URL(request.url),daily=url.searchParams.get("daily")==="1";
 const bearer=request.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/);
 if(!bearer)return null;
 const hash=createHash("sha256").update(bearer[1]).digest("hex"),db=createAdminClient();
 const rows=await db.from("agent_pdv_modules").select("id,organization_id,agent_id,config").eq("provider","onii").eq("enabled",true).eq("paused",false)
  .eq(daily?"config->oniiDailyArchive->>keyHash":"config->oniiRecovery->>keyHash",hash).limit(2);
 // A failed database lookup cannot establish revocation of the key.
 if(rows.error||!Array.isArray(rows.data))throw new Error("module_lookup_unavailable");
 if(rows.data.length!==1)return null;
 const module=rows.data[0],cfg=daily?archiveConfig.safeParse(module.config?.oniiDailyArchive):tokenConfig.safeParse(module.config?.oniiRecovery);
 if(!cfg.success||cfg.data.keyHash!==hash||("expiresAt" in cfg.data&&Date.parse(cfg.data.expiresAt)<=Date.now()))return null;
 const rate=await consumeRateLimit({scope:"onii-archive-recovery",subject:module.id,limit:120,windowSeconds:60});
 if(!rate.allowed)throw new OniiRateLimited(rate);
 const grants=await loadLocalPdvCaptureGrantsStrict(db,{organizationId:module.organization_id,agentId:module.agent_id,cameraIds:[cfg.data.cameraId],includeOnii:true});
 const grant=grants.find(g=>g.provider==="onii"&&g.moduleId===module.id&&g.cameraId===cfg.data.cameraId);
 if(!grant)return null;
 const days="firstDay" in cfg.data?oniiClosedArchiveDays(cfg.data.firstDay):[cfg.data.day];
 const day=daily?url.searchParams.get("day"):days[0];
 if(day&&!days.includes(day))return null;
 const captureFrom="firstDay" in cfg.data?new Date(Math.max(Date.parse(grant.captureStartedAt),Date.parse(grant.salesVisibleFrom??grant.captureStartedAt),Date.parse(oniiDayWindow(cfg.data.firstDay).start))).toISOString():grant.captureStartedAt;
 return {db,grant,days,day,daily,captureFrom};
}
type Auth=NonNullable<Awaited<ReturnType<typeof scope>>>;
/** Exact counts, stable pagination and failure on a concurrent changing snapshot.
 * Imports accept up to 10,000 transactions; never silently truncate at the
 * PostgREST default of 1,000. */
async function readAll<T>(fetchPage:(from:number,to:number)=>PromiseLike<{data:T[]|null;error:unknown;count:number|null}>):Promise<T[]|null>{
 const result:T[]=[];let expected:number|null=null;
 for(let from=0;from<10000;from+=1000){
  const page=await fetchPage(from,from+999);
  if(page.error||!page.data||page.count===null||page.count>10000||(expected!==null&&page.count!==expected))return null;
  expected=page.count;result.push(...page.data);
  if(result.length===expected)return result;
  if(page.data.length!==1000||result.length>expected)return null;
 }
 return null;
}
async function loadWindows(auth:Auth){
 const {db,grant,day,daily}=auth;if(!day)return null;
 const dayRange=oniiDayWindow(day);
 const [facts,receipts]=await Promise.all([
  readAll<{sale_id:string;fact:unknown}>((from,to)=>db.from("onii_daily_facts").select("sale_id,fact",{count:"exact"}).eq("module_id",grant.moduleId).eq("local_date",day).order("sale_id").range(from,to)),
  readAll<{sale_id:string;sale_received_at:string}>((from,to)=>db.from("agent_pdv_receipts").select("sale_id,sale_received_at",{count:"exact"}).eq("module_id",grant.moduleId).eq("terminal_id",grant.terminalId)
   .gte("sale_received_at",dayRange.start).lt("sale_received_at",dayRange.end).order("sale_id").range(from,to))
 ]);
 if(!facts||!receipts)return null;
 // Daily reports cannot establish a neighboring day's transactions until
 // that report arrives. Never claim a dedicated window spanning midnight.
 const lower=daily?new Date(Math.max(Date.parse(grant.captureStartedAt),Date.parse(dayRange.start))).toISOString():grant.captureStartedAt;
 const upper=daily?new Date(Math.min(Date.parse(grant.captureEndsAt),Date.parse(dayRange.end))).toISOString():grant.captureEndsAt;
 const windows=planOniiArchiveWindows(receipts,facts,{start:lower,end:upper,visibleFrom:grant.salesVisibleFrom},{allowSharedContext:daily});
 return {windows,receipts:receipts.length};
}
export async function GET(request:Request){
 try{
  const auth=await scope(request);if(!auth)return reply({ok:false,error:"unauthorized"},401);
  const {db,grant}=auth;
  if(new URL(request.url).searchParams.get("rubiPeriod")==="1"){
   if(!auth.daily||auth.day||!periodReviewEnabled()||!rubiPublicationConfig(grant))return reply({ok:false,error:"unavailable"},404);
   const offset=new URL(request.url).searchParams.get("offset")??"0";
   if(!/^(?:0|[1-9][0-9]{0,3})$/.test(offset)||Number(offset)>2000)return reply({ok:false,error:"invalid"},400);
   const data=await listRubiPeriodReviewJobs(grant,auth.captureFrom,grant.captureEndsAt,Number(offset),request.signal,new URL(request.url).searchParams.get("parts")==="1");
   return data?reply(data):reply({ok:false,error:"period_pending"},409);
  }
  if(auth.daily&&!auth.day){
   const days=await Promise.all(auth.days.map(async day=>{
    const found=await db.from("onii_daily_facts").select("sale_id").eq("module_id",grant.moduleId).eq("local_date",day).limit(1);
    if(found.error)throw Error("import_status");
    return found.data?.length?day:null;
   }));
   const extra:Record<string,unknown>={};
   if(grant.captureProfile){
    const leaseScope:CaptureLeaseScope={purpose:"onii",organizationId:grant.organizationId,agentId:grant.agentId,cameraId:grant.cameraId,
     bindingId:grant.moduleId,revision:grant.captureProfile.revision};
    if(privateCaptureLeaseOptIn(leaseScope,new URL(request.url).searchParams.get("captureLease")==="1",process.env.MONITORIA_PRIVATE_CAPTURE_LEASE_SCOPES)){
     const lease=buildPrivateCaptureLease(leaseScope,auth.captureFrom,grant.captureEndsAt);
     if(lease)extra.privateCaptureLease=lease;
    }
   }
   return reply({ok:true,days:days.filter(Boolean),captureFrom:auth.captureFrom,captureUntil:grant.captureEndsAt,...extra});
  }
  const planned=await loadWindows(auth);if(!planned)return reply({ok:false,error:"unavailable"},503);
  const {windows,receipts}=planned;
  // The optional Rubi-only queue includes fiscal clips already ready in the
  // legacy flow. The worker retains its own pair receipts; no fiscal row is changed.
  const params=new URL(request.url).searchParams;
  if(params.get("rubiPair")==="1"){
   if(!auth.daily||!auth.day||!rubiPublicationConfig(grant))return reply({ok:false,error:"unavailable"},404);
   const offset=params.get("offset")??"0";
   if(!/^(?:0|[1-9][0-9]{0,4})$/.test(offset)||Number(offset)>10000)return reply({ok:false,error:"invalid"},400);
   const at=Number(offset),jobs=windows.slice(at,at+32);
   return reply({ok:true,jobs,nextOffset:at+jobs.length<windows.length?at+jobs.length:null});
  }
  if(!windows.length)return reply({ok:true,jobs:[],ready:0,receipts,eligible:0});
  // Bound IN URL size independently of the number of fiscal rows in a day.
  const ready=new Set<string>();
  for(let n=0;n<windows.length;n+=100){
   const existing=await db.from("pdv_sale_clips").select("sale_id,status").eq("local_module_id",grant.moduleId).eq("organization_id",grant.organizationId).eq("camera_id",grant.cameraId).eq("part_index",0).in("sale_id",windows.slice(n,n+100).map(w=>w.saleId)).limit(101);
   if(existing.error)return reply({ok:false,error:"unavailable"},503);
   for(const row of existing.data??[])if(row.status==="ready")ready.add(row.sale_id);
  }
  return reply({ok:true,jobs:windows.filter(w=>!ready.has(w.saleId)),ready:ready.size,receipts,eligible:windows.length});
 }catch(error){return scopeFailure(error);}
}
export async function POST(request:Request){
 try{
  const auth=await scope(request);if(!auth)return reply({ok:false,error:"unauthorized"},401);
  // Larger input is isolated to the explicit opt-in observation transport.
  // The legacy POST parser and its 2 KiB contract remain unchanged.
  const params=new URL(request.url).searchParams;
  const product=params.get("rubiProduct")==="1";
  const door=params.has("door");
  if(door&&(!product||params.get("door")!=="1"||params.getAll("door").length!==1||params.getAll("rubiProduct").length!==1))
   return reply({ok:false,error:"invalid"},400);
  if(product||params.get("rubiObservation")==="1"){
   if(product&&params.has("rubiObservation"))return reply({ok:false,error:"invalid"},400);
   const maxBytes=product?PRODUCT_MAX:OBSERVATION_MAX;
   if(!auth.daily||auth.day||!rubiObservationEnabled()||!rubiPublicationConfig(auth.grant))return reply({ok:false,error:"unavailable"},404);
   const rate=await consumeRateLimit({scope:product?"rubi-product-review":"rubi-observation-ingest",subject:auth.grant.moduleId,limit:product?24:4,windowSeconds:60});
   if(!rate.allowed)return reply({ok:false,error:"observation_pending"},429);
   const length=Number(request.headers.get("content-length")??0);
   if(!Number.isSafeInteger(length)||length<0||length>maxBytes||!request.body)return reply({ok:false,error:"invalid"},400);
   const reader=request.body.getReader();let size=0;const parts:Uint8Array[]=[];
   try{while(true){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.length;if(size>maxBytes){await reader.cancel();return reply({ok:false,error:"invalid"},400);}parts.push(chunk.value);}}finally{reader.releaseLock();}
   const raw=new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(parts,size));
   if(product){
    const saved=await handleRubiProduct(auth.grant,auth.captureFrom,auth.grant.captureEndsAt,raw,request.signal,door);
    return saved?reply(saved):reply({ok:false,error:"product_pending"},409);
   }
   const result=await handleRubiObservationIngest(auth.grant,auth.captureFrom,raw,request.signal);
   return result?reply(result):reply({ok:false,error:"observation_pending"},409);
  }
  if(Number(request.headers.get("content-length")??0)>2048)return reply({ok:false,error:"invalid"},400);
  const raw=await request.text();if(raw.length>2048)return reply({ok:false,error:"invalid"},400);
  const parsed=action.safeParse(JSON.parse(raw));if(!parsed.success)return reply({ok:false,error:"invalid"},400);
  const v=parsed.data,{db,grant}=auth;
  if(v.action==="rubi_source_prepare"||v.action==="rubi_source_confirm"){
   if(!auth.daily||auth.day||!rubiPublicationConfig(grant))return reply({ok:false,error:"unavailable"},404);
   const rate=await consumeRateLimit({scope:"rubi-source-conservation",subject:grant.moduleId,limit:4,windowSeconds:60});
   if(!rate.allowed)return reply({ok:false,error:"source_pending"},429);
   const result=await handleRubiSourceConservation(grant,auth.captureFrom,v.source,v.action==="rubi_source_confirm"?v.etag:undefined,request.signal);
   return result?reply({ok:true,...result}):reply({ok:false,error:"source_pending"},409);
  }
  if(v.action==="rubi_period_prepare"||v.action==="rubi_period_publish"){
   if(!auth.daily||auth.day||!periodReviewEnabled()||!rubiPublicationConfig(grant))return reply({ok:false,error:"unavailable"},404);
   const rate=await consumeRateLimit({scope:"rubi-period-review-pair",subject:grant.moduleId,limit:4,windowSeconds:60});
   if(!rate.allowed)return reply({ok:false,error:"period_pending"},429);
   const result=await handleRubiPeriodReviewPair(grant,auth.captureFrom,grant.captureEndsAt,v,v.action==="rubi_period_publish",request.signal);
   return result?reply({ok:true,...result}):reply({ok:false,error:"period_pending"},409);
  }
  const planned=await loadWindows(auth);if(!planned)return reply({ok:false,error:"unavailable"},503);
  const w=planned.windows.find(x=>x.saleId===v.saleId);if(!w)return reply({ok:false,error:"window_unavailable"},404);
  if(v.action==="rubi_pair_prepare"||v.action==="rubi_pair_publish"){
   if(!auth.daily||!auth.day||!rubiPublicationConfig(grant))return reply({ok:false,error:"unavailable"},404);
   if(v.action==="rubi_pair_publish"){
    const rate=await consumeRateLimit({scope:"rubi-pair-publication",subject:grant.moduleId,limit:4,windowSeconds:60});
    if(!rate.allowed)return reply({ok:false,error:"pair_pending"},429);
   }
   const result=await handleRubiPairPublication(grant,w,v.clips,v.action==="rubi_pair_publish",request.signal);
   return result?reply({ok:true,...result}):reply({ok:false,error:"pair_pending"},409);
  }
  const find=()=>db.from("pdv_sale_clips").select("id,status,claim_token,lease_expires_at,attempts,requested_start_at,requested_end_at,expires_at,content_sha256,byte_size").eq("organization_id",grant.organizationId).eq("local_module_id",grant.moduleId).eq("sale_id",v.saleId).eq("camera_id",grant.cameraId).eq("agent_id",grant.agentId).eq("zone_id",grant.zoneId).eq("terminal_id",grant.terminalId).eq("part_index",0);
  let pre=await find().maybeSingle();if(pre.error)return reply({ok:false,error:"unavailable"},503);
  if(v.action==="claim"){
   if(!pre.data){
    const inserted=await db.from("pdv_sale_clips").insert({organization_id:grant.organizationId,local_module_id:grant.moduleId,
     agent_id:grant.agentId,camera_id:grant.cameraId,zone_id:grant.zoneId,branch_code:grant.branchCode,terminal_id:grant.terminalId,
     sale_id:v.saleId,part_index:0,part_count:1,requested_start_at:w.start,requested_end_at:w.end,estimated_start:true,
     status:"claimed",error_code:w.contextOnly?ONII_SHARED_CONTEXT_CODE:null,claim_token:randomUUID(),lease_expires_at:new Date(Date.now()+900000).toISOString(),attempts:1,expires_at:new Date(Date.parse(w.end)+7*86400000).toISOString()});
    if(inserted.error&&inserted.error.code!=="23505")return reply({ok:false,error:"unavailable"},503);
    pre=await find().maybeSingle();
   }
   const c=pre.data;if(pre.error||!c||Date.parse(c.requested_start_at)!==Date.parse(w.start)||Date.parse(c.requested_end_at)!==Date.parse(w.end)||Date.parse(c.expires_at)<=Date.now())return reply({ok:false,error:"conflict"},409);
   if(c.status==="ready")return reply({ok:true,ready:true});
   if(c.status==="claimed"&&Date.parse(c.lease_expires_at??"")>Date.now()){
    // Live claim belongs only to the short-lived module capability.
    const path=grant.organizationId+"/"+grant.cameraId+"/"+c.id+".mp4";
    const url=await db.storage.from("pdv-sale-clips").createSignedUploadUrl(path,{upsert:false});
    return url.error||!url.data?reply({ok:false,error:"storage"},503):reply({ok:true,claimToken:c.claim_token,signedUrl:url.data.signedUrl});
   }
   if(c.attempts>=8)return reply({ok:false,error:"retry_exhausted"},409);
   const claimToken=randomUUID(),now=new Date().toISOString();
   const claim=await db.from("pdv_sale_clips").update({status:"claimed",claim_token:claimToken,lease_expires_at:new Date(Date.now()+900000).toISOString(),attempts:c.attempts+1,updated_at:now})
    .eq("id",c.id).eq("organization_id",grant.organizationId).eq("local_module_id",grant.moduleId).eq("status",c.status).eq("attempts",c.attempts).select("id").maybeSingle();
   if(claim.error||!claim.data)return reply({ok:false,error:"claim_conflict"},409);
   const signed=await db.storage.from("pdv-sale-clips").createSignedUploadUrl(grant.organizationId+"/"+grant.cameraId+"/"+c.id+".mp4",{upsert:false});
   return signed.error||!signed.data?reply({ok:false,error:"storage"},503):reply({ok:true,claimToken,signedUrl:signed.data.signedUrl});
  }
  const c=pre.data;
  if(pre.error||!c)return reply({ok:false,error:"not_found"},404);
  if(c.status==="ready")return c.content_sha256===v.sha256&&Number(c.byte_size)===v.byteSize?reply({ok:true,duplicate:true}):reply({ok:false,error:"conflict"},409);
  if(c.status!=="claimed"||c.claim_token!==v.claimToken||Date.parse(c.lease_expires_at??"")<=Date.now()||
    Date.parse(c.requested_start_at)!==Date.parse(w.start)||Date.parse(c.requested_end_at)!==Date.parse(w.end))return reply({ok:false,error:"claim_expired"},409);
  const duration=(Date.parse(w.end)-Date.parse(w.start))/1000;
  if(Math.abs(v.durationSeconds-duration)>3)return reply({ok:false,error:"incomplete"},422);
  const object=await db.storage.from("pdv-sale-clips").info(grant.organizationId+"/"+grant.cameraId+"/"+c.id+".mp4");
  if(object.error||!object.data||Number(object.data.size)!==v.byteSize||String(object.data.contentType??"").split(";")[0]!=="video/mp4")return reply({ok:false,error:"media_not_uploaded"},409);
  const now=new Date().toISOString();
  const completed=await db.from("pdv_sale_clips").update({status:"ready",claim_token:null,lease_expires_at:null,byte_size:v.byteSize,content_sha256:v.sha256,
   actual_duration_seconds:v.durationSeconds,visual_submitted:false,
   analysis_state:w.contextOnly?"inconclusive":"pending",error_code:w.contextOnly?ONII_SHARED_CONTEXT_CODE:null,
   ...(w.contextOnly?{analysis_summary:ONII_SHARED_CONTEXT_SUMMARY,analysis_saved_at:now,analysis_count_limited:true}:{}),
   ready_at:now,updated_at:now,next_attempt_at:now})
   .eq("id",c.id).eq("organization_id",grant.organizationId).eq("local_module_id",grant.moduleId).eq("status","claimed").eq("claim_token",v.claimToken).select("id").maybeSingle();
  return completed.error||!completed.data?reply({ok:false,error:"completion_conflict"},409):reply({ok:true});
 }catch(error){return scopeFailure(error);}
}
