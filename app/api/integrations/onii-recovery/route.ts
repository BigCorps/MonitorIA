import {createHash,randomUUID} from "node:crypto";
import {NextResponse} from "next/server";
import {z} from "zod";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {loadLocalPdvCaptureGrants} from "@/src/pdv/local-receipt-clip-queue";
import {consumeRateLimit} from "@/src/lib/rate-limit";
import {planOniiArchiveWindows} from "@/src/pdv/onii-archive-plan";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const tokenConfig=z.object({keyHash:z.string().regex(/^[0-9a-f]{64}$/),day:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),expiresAt:z.string().datetime({offset:true}),cameraId:z.string().uuid()}).strict();
const saleId=z.string().regex(/^[a-f0-9]{24}$/i);
const action=z.discriminatedUnion("action",[
 z.object({action:z.literal("claim"),saleId}).strict(),
 z.object({action:z.literal("complete"),saleId,claimToken:z.string().uuid(),sha256:z.string().regex(/^[a-f0-9]{64}$/),byteSize:z.number().int().min(10000).max(100*1024*1024),durationSeconds:z.number().min(130).max(150)}).strict()
]);
async function scope(request:Request){
 const bearer=request.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/);
 if(!bearer)return null;
 const hash=createHash("sha256").update(bearer[1]).digest("hex"),db=createAdminClient();
 const rows=await db.from("agent_pdv_modules").select("id,organization_id,agent_id,config").eq("provider","onii").eq("enabled",true).eq("paused",false)
  .eq("config->oniiRecovery->>keyHash",hash).limit(2);
 if(rows.error||rows.data?.length!==1)return null;
 const module=rows.data[0],cfg=tokenConfig.safeParse(module.config?.oniiRecovery);
 if(!cfg.success||cfg.data.keyHash!==hash||Date.parse(cfg.data.expiresAt)<=Date.now())return null;
 const rate=await consumeRateLimit({scope:"onii-archive-recovery",subject:module.id,limit:120,windowSeconds:60});
 if(!rate.allowed)return null;
 const grants=await loadLocalPdvCaptureGrants(db,{organizationId:module.organization_id,agentId:module.agent_id,cameraIds:[cfg.data.cameraId],includeOnii:true});
 const grant=grants.find(g=>g.provider==="onii"&&g.moduleId===module.id&&g.cameraId===cfg.data.cameraId);
 if(!grant)return null;
 const [facts,receipts]=await Promise.all([
  db.from("onii_daily_facts").select("sale_id,fact",{count:"exact"}).eq("module_id",module.id).eq("local_date",cfg.data.day).limit(1001),
  db.from("agent_pdv_receipts").select("sale_id,sale_received_at",{count:"exact"}).eq("module_id",module.id).eq("terminal_id",grant.terminalId)
   .gte("sale_received_at",cfg.data.day+"T03:00:00Z").lt("sale_received_at",new Date(Date.parse(cfg.data.day+"T03:00:00Z")+86400000).toISOString()).limit(1001)
 ]);
 if(facts.error||receipts.error||!facts.data||!receipts.data||facts.data.length>1000||receipts.data.length>1000||facts.count!==facts.data.length||receipts.count!==receipts.data.length)return null;
 const windows=planOniiArchiveWindows(receipts.data,facts.data,{start:grant.captureStartedAt,end:grant.captureEndsAt,visibleFrom:grant.salesVisibleFrom});
 return {db,grant,windows};
}
export async function GET(request:Request){
 try{
  const auth=await scope(request);if(!auth)return reply({ok:false,error:"unauthorized"},401);
  const {db,grant,windows}=auth;
  if(!windows.length)return reply({ok:true,jobs:[],ready:0});
  const existing=await db.from("pdv_sale_clips").select("sale_id,status").eq("local_module_id",grant.moduleId).eq("organization_id",grant.organizationId).eq("part_index",0).in("sale_id",windows.map(w=>w.saleId)).limit(1001);
  if(existing.error)return reply({ok:false,error:"unavailable"},503);
  const ready=new Set((existing.data??[]).filter(r=>r.status==="ready").map(r=>r.sale_id));
  return reply({ok:true,jobs:windows.filter(w=>!ready.has(w.saleId)),ready:ready.size});
 }catch{return reply({ok:false,error:"unavailable"},503);}
}
export async function POST(request:Request){
 try{
  const auth=await scope(request);if(!auth)return reply({ok:false,error:"unauthorized"},401);
  if(Number(request.headers.get("content-length")??0)>2048)return reply({ok:false,error:"invalid"},400);
  const raw=await request.text();if(raw.length>2048)return reply({ok:false,error:"invalid"},400);
  const parsed=action.safeParse(JSON.parse(raw));if(!parsed.success)return reply({ok:false,error:"invalid"},400);
  const v=parsed.data,{db,grant,windows}=auth;
  const w=windows.find(x=>x.saleId===v.saleId);if(!w)return reply({ok:false,error:"window_unavailable"},404);
  const find=()=>db.from("pdv_sale_clips").select("id,status,claim_token,lease_expires_at,attempts,requested_start_at,requested_end_at,expires_at,content_sha256,byte_size").eq("organization_id",grant.organizationId).eq("local_module_id",grant.moduleId).eq("sale_id",v.saleId).eq("camera_id",grant.cameraId).eq("agent_id",grant.agentId).eq("zone_id",grant.zoneId).eq("terminal_id",grant.terminalId).eq("part_index",0);
  let pre=await find().maybeSingle();if(pre.error)return reply({ok:false,error:"unavailable"},503);
  if(v.action==="claim"){
   if(!pre.data){
    const inserted=await db.from("pdv_sale_clips").insert({organization_id:grant.organizationId,local_module_id:grant.moduleId,
     agent_id:grant.agentId,camera_id:grant.cameraId,zone_id:grant.zoneId,branch_code:grant.branchCode,terminal_id:grant.terminalId,
     sale_id:v.saleId,part_index:0,part_count:1,requested_start_at:w.start,requested_end_at:w.end,estimated_start:true,
     status:"claimed",claim_token:randomUUID(),lease_expires_at:new Date(Date.now()+900000).toISOString(),attempts:1,expires_at:new Date(Date.parse(w.end)+7*86400000).toISOString()});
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
   actual_duration_seconds:v.durationSeconds,visual_submitted:false,analysis_state:"pending",error_code:null,ready_at:now,updated_at:now,next_attempt_at:now})
   .eq("id",c.id).eq("organization_id",grant.organizationId).eq("local_module_id",grant.moduleId).eq("status","claimed").eq("claim_token",v.claimToken).select("id").maybeSingle();
  return completed.error||!completed.data?reply({ok:false,error:"completion_conflict"},409):reply({ok:true});
 }catch{return reply({ok:false,error:"unavailable"},503);}
}
