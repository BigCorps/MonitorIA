import {randomUUID} from "node:crypto";
import {NextResponse,type NextRequest} from "next/server";
import {authenticateAgent} from "@/src/lib/agent-auth";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {loadIntegrationAssignmentGroups} from "@/src/pdv-legal/integration-assignment";
import {planPdvSaleClipParts} from "@/src/pdv-legal/sale-clip-plan";
import {consumeRateLimit,rateLimitHeaders} from "@/src/lib/rate-limit";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;
const bucket="pdv-sale-clips";
const unavailable=()=>NextResponse.json({ok:false,error:"pdv_clip_unavailable"},{status:404,headers:{"Cache-Control":"private, no-store"}});
const response=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
type Binding=Readonly<{cameraId:string;zoneId:string;branchCode:string;terminalId:string}>;
/**
 * A sale is the work order: no dependence on motion detection or periodic
 * activity caps. Each claimed MP4 belongs to one fiscal sale + POS zone.
 * The database is private and only the authenticated Agent can see its jobs.
 */
export async function GET(request:NextRequest){
 if(process.env.PDV_SALE_CLIPS_ENABLED!=="true"||process.env.PDV_TEMPORAL_API_ENABLED!=="true")return unavailable();
 const agent=await authenticateAgent(request);if(!agent)return response({ok:false,error:"unauthorized"},401);
 try{
  const limit=await consumeRateLimit({scope:"pdv-sale-clip-poll",subject:agent.id,limit:30,windowSeconds:60});
  if(!limit.allowed)return NextResponse.json({ok:false,error:"too_many_requests"},{status:429,headers:{...rateLimitHeaders(limit),"Cache-Control":"private, no-store"}});
 }catch{return response({ok:false,error:"unavailable"},503);}
 const admin=createAdminClient(),now=Date.now(),nowIso=new Date(now).toISOString();
 try{
  const links=await admin.from("agent_cameras").select("camera_id").eq("agent_id",agent.id)
    .eq("enabled",true).limit(33);
  if(links.error||!links.data||links.data.length>32)return unavailable();
  if(!links.data.length)return response({ok:true,request:null});
  const ids=links.data.map(link=>String(link.camera_id)).filter(id=>uuid.test(id));
  if(ids.length!==links.data.length)return unavailable();
  const scopedIds=agent.androidAuthorization ? ids.filter(id=>agent.androidAuthorization!.cameraIds.includes(id)) : ids;
  if(!scopedIds.length)return response({ok:true,request:null});
  const cameraRows=await admin.from("cameras").select("id").eq("organization_id",agent.organizationId)
    .eq("site_id",agent.siteId).in("id",scopedIds).limit(33);
  if(cameraRows.error||!cameraRows.data)return unavailable();
  const validIds=cameraRows.data.map(c=>String(c.id));
  if(!validIds.length)return response({ok:true,request:null});
  const groups=await loadIntegrationAssignmentGroups(admin,agent.organizationId,validIds);
  const authorized:Binding[]=[];
  for(const [cameraId,assignments] of Object.entries(groups))for(const a of assignments){
    if(a.organizationId!==agent.organizationId||a.cameraId!==cameraId)continue;
    authorized.push({cameraId,zoneId:a.zoneId,branchCode:a.branchId,terminalId:a.terminalId.toUpperCase()});
  }
  if(!authorized.length)return response({ok:true,request:null});
  // Only sales the fiscal integration has ALREADY written. No receipt items,
  // customer identity, card details or provider credentials are transmitted.
  const sales=await admin.from("pdv_legal_sale_records")
    .select("branch_code,terminal_id,sale_id,opened_at,received_at")
    .eq("organization_id",agent.organizationId)
    .in("branch_code",[...new Set(authorized.map(a=>a.branchCode))])
    .gte("received_at",new Date(now-35*60000).toISOString())
    .lte("received_at",new Date(now-2000).toISOString())
    .order("received_at",{ascending:false}).limit(150);
  if(sales.error||!sales.data)return unavailable();
  const created=[];
  for(const sale of sales.data){
    const bindings=authorized.filter(a=>a.branchCode===sale.branch_code&&a.terminalId===String(sale.terminal_id).toUpperCase());
    if(bindings.length!==1)continue;const binding=bindings[0]!;
    const parts=planPdvSaleClipParts({openedAt:sale.opened_at,receivedAt:sale.received_at});
    for(const part of parts){
      if(Date.parse(part.clipEndsAt)>now-1000)continue;
      const expired=Date.parse(part.clipStartsAt)<now-35*60000;
      created.push({
        organization_id:agent.organizationId,branch_code:sale.branch_code,terminal_id:sale.terminal_id,
        sale_id:sale.sale_id,camera_id:binding.cameraId,zone_id:binding.zoneId,agent_id:agent.id,
        part_index:part.partIndex,part_count:part.partCount,requested_start_at:part.clipStartsAt,
        requested_end_at:part.clipEndsAt,estimated_start:part.estimatedStart,
        status:expired?"unavailable":"pending",
        error_code:expired?"source_expired_before_request":null,
        expires_at:new Date(Date.parse(sale.received_at)+7*86400_000).toISOString(),
      });
    }
  }
  if(created.length){
    const insert=await admin.from("pdv_sale_clips").upsert(created,{
      onConflict:"organization_id,branch_code,terminal_id,sale_id,part_index",ignoreDuplicates:true,
    });
    if(insert.error)return unavailable();
  }
  // A crashed Agent must not hold a receipt forever. Only expired claims are
  // returned to the queue; ready objects are immutable and never reclamed.
  await admin.from("pdv_sale_clips").update({status:"retry",claim_token:null,lease_expires_at:null,
    next_attempt_at:nowIso,updated_at:nowIso,error_code:"lease_expired"})
    .eq("organization_id",agent.organizationId).eq("agent_id",agent.id)
    .eq("status","claimed").lt("lease_expires_at",nowIso).lt("attempts",5);
  await admin.from("pdv_sale_clips").update({status:"unavailable",claim_token:null,lease_expires_at:null,
    updated_at:nowIso,error_code:"retry_exhausted"})
    .eq("organization_id",agent.organizationId).eq("agent_id",agent.id)
    .eq("status","claimed").lt("lease_expires_at",nowIso).gte("attempts",5);
  // Video ring is finite. Fail closed rather than retrying source timestamps
  // which have already been pruned, even if earlier retries were admitted.
  await admin.from("pdv_sale_clips").update({
    status:"unavailable",claim_token:null,lease_expires_at:null,
    updated_at:nowIso,error_code:"source_expired_before_capture",
  }).eq("organization_id",agent.organizationId).eq("agent_id",agent.id)
    .in("status",["pending","retry"])
    .lt("requested_start_at",new Date(now-35*60000).toISOString());
  const pending=await admin.from("pdv_sale_clips")
    .select("id,camera_id,zone_id,branch_code,terminal_id,part_index,part_count,requested_start_at,requested_end_at,estimated_start,status,attempts")
    .eq("organization_id",agent.organizationId).eq("agent_id",agent.id)
    .in("status",["pending","retry"]).lte("next_attempt_at",nowIso)
    .gt("expires_at",nowIso)
    .order("requested_start_at",{ascending:true}).limit(8);
  if(pending.error||!pending.data)return unavailable();
  for(const item of pending.data){
    if(!authorized.some(a=>a.cameraId===item.camera_id&&a.zoneId===item.zone_id&&
      a.branchCode===item.branch_code&&a.terminalId===String(item.terminal_id).toUpperCase()))continue;
    const claimToken=randomUUID(),lease=new Date(now+5*60000).toISOString();
    const claimed=await admin.from("pdv_sale_clips").update({status:"claimed",claim_token:claimToken,
      lease_expires_at:lease,attempts:Number(item.attempts)+1,updated_at:nowIso})
      .eq("organization_id",agent.organizationId).eq("agent_id",agent.id)
      .eq("id",item.id).eq("status",item.status).eq("attempts",item.attempts)
      .select("id").maybeSingle();
    if(claimed.error||!claimed.data)continue;
    const storagePath=agent.organizationId+"/"+item.camera_id+"/"+item.id+".mp4";
    const [signed,preview]=await Promise.all([
      admin.storage.from(bucket).createSignedUploadUrl(storagePath,{upsert:true}),
      admin.storage.from("pdv-sale-frames").createSignedUploadUrl(
        agent.organizationId+"/"+item.camera_id+"/"+item.id+".jpg",{upsert:true}),
    ]);
    if(signed.error||!signed.data?.signedUrl||preview.error||!preview.data?.signedUrl){
      await admin.from("pdv_sale_clips").update({status:"retry",claim_token:null,
        lease_expires_at:null,next_attempt_at:new Date(now+60000).toISOString(),
        error_code:"sign_failed",updated_at:nowIso}).eq("id",item.id).eq("claim_token",claimToken);
      return response({ok:false,error:"storage_unavailable"},503);
    }
    const durationSeconds=(Date.parse(item.requested_end_at)-Date.parse(item.requested_start_at))/1000;
    return response({ok:true,request:{requestId:item.id,claimToken,cameraId:item.camera_id,
      organizationId:agent.organizationId,
      branchCode:item.branch_code,terminalId:item.terminal_id,zoneId:item.zone_id,
      partIndex:item.part_index,partCount:item.part_count,estimatedStart:item.estimated_start,
      clipStartsAt:item.requested_start_at,clipEndsAt:item.requested_end_at,durationSeconds,
      signedUrl:signed.data.signedUrl,previewSignedUrl:preview.data.signedUrl}});
  }
  return response({ok:true,request:null});
 }catch{return response({ok:false,error:"pdv_clip_unavailable"},503);}
}
