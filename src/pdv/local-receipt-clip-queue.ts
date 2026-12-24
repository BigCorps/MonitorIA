import type {SupabaseClient} from "@supabase/supabase-js";
import {historicalClipDeadline,loadHistoricalEvidenceWindow,type HistoricalEvidenceWindow} from "@/src/lib/historical-evidence-window";
import {parseTemporalZone} from "@/src/pdv-legal/temporal-zone";
import {planLocalPdvReceiptClips,type LocalPdvCaptureGrant} from "./local-receipt-clip-plan";

type ModuleScope=Readonly<{organizationId:string;agentId?:string;cameraIds:readonly string[];includeOnii?:boolean}>;
type LocalBinding=LocalPdvCaptureGrant&Readonly<{salesVisibleFrom:string|null;historicalWindow?:HistoricalEvidenceWindow;captureProfile?:Readonly<{profileId:string;revision:string}>}>;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function validPolygon(raw:unknown){
 return Array.isArray(raw)&&raw.length>=3&&raw.length<=24&&raw.every(p=>p&&
  typeof p.x==="number"&&typeof p.y==="number"&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&
  p.x>=0&&p.x<=1&&p.y>=0&&p.y<=1);
}
/** Authenticated agent / customer organization scope must be established by caller.
 * Do not infer grants from payment receipts or from nearby motion events. */
export async function loadLocalPdvCaptureGrants(admin:SupabaseClient,scope:ModuleScope,now=Date.now()):Promise<LocalBinding[]>{
 return loadLocalPdvGrants(admin,scope,now,false);
}
/** A caller that must distinguish an unavailable authorization lookup from a
 * confirmed denial. No grant is returned on any failed lookup; other consumers
 * retain their existing fail-closed empty-list behavior. */
export async function loadLocalPdvCaptureGrantsStrict(admin:SupabaseClient,scope:ModuleScope,now=Date.now()):Promise<LocalBinding[]>{
 return loadLocalPdvGrants(admin,scope,now,false,true);
}
// Private purpose switch: only the dedicated ready-media reader may request
// a historical window. Capture workers always use the public capture export.
async function loadLocalPdvGrants(admin:SupabaseClient,scope:ModuleScope,now:number,readHistorical:boolean,strictAvailability=false):Promise<LocalBinding[]>{
 if(process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED!=="true"||!uuid.test(scope.organizationId)||
   !scope.cameraIds.length||scope.cameraIds.length>32||scope.cameraIds.some(c=>!uuid.test(c)))return [];
 const checkAvailability=(...results:{error:unknown}[])=>{
  if(strictAvailability&&results.some(r=>r.error))throw new Error("pdv_grant_unavailable");
 };
 try{
  const gate=await admin.from("pdv_temporal_gates").select("enabled").eq("organization_id",scope.organizationId).maybeSingle();
  checkAvailability(gate);
  if(gate.error||gate.data?.enabled!==true)return [];
  let query=admin.from("agent_pdv_modules").select("id,agent_id,site_id,organization_id,provider,branch_code,activated_at,sales_visible_from")
    .eq("organization_id",scope.organizationId).eq("enabled",true).eq("paused",false).not("activated_at","is",null);
  if(scope.agentId)query=query.eq("agent_id",scope.agentId);
  const modules=await query.limit(33);
  checkAvailability(modules);
  if(strictAvailability&&!Array.isArray(modules.data))throw new Error("pdv_grant_unavailable");
  if(modules.error||!modules.data?.length||modules.data.length>32)return [];
  const bindings=await admin.from("agent_pdv_terminals").select("module_id,terminal_id,camera_id,zone_id")
   .in("module_id",modules.data.map(m=>m.id)).in("camera_id",[...scope.cameraIds]).limit(129);
  checkAvailability(bindings);
  if(strictAvailability&&!Array.isArray(bindings.data))throw new Error("pdv_grant_unavailable");
  if(bindings.error||!bindings.data||bindings.data.length>128)return [];
  const out:LocalBinding[]=[];
  for(const b of bindings.data){
   const m=modules.data.find(m=>m.id===b.module_id);
   if(!m||! /^[1-9]\d{0,9}$/.test(b.terminal_id)||!(m.provider==="syndata"&&/^[1-9]\d{0,9}$/.test(m.branch_code)||scope.includeOnii&&m.provider==="onii"&&/^[a-z0-9][a-z0-9_-]{0,29}$/.test(m.branch_code)))continue;
   const [camera,zone,rights,link,agent]=await Promise.all([
    admin.from("cameras").select("id,pairing_status").eq("id",b.camera_id).eq("organization_id",scope.organizationId).eq("site_id",m.site_id).maybeSingle(),
    admin.from("camera_zones").select("camera_profile_id,zone_type,polygon").eq("id",b.zone_id).eq("organization_id",scope.organizationId).maybeSingle(),
    admin.from("camera_entitlements").select("monitoring_allowed,plan_code,clip_enabled,access_source,period_starts_at,period_ends_at,capture_ends_at,grace_ends_at")
     .eq("camera_id",b.camera_id).eq("organization_id",scope.organizationId).maybeSingle(),
    admin.from("agent_cameras").select("camera_id").eq("agent_id",m.agent_id).eq("camera_id",b.camera_id).eq("enabled",true).maybeSingle(),
    admin.from("agents").select("id").eq("id",m.agent_id).eq("organization_id",scope.organizationId).eq("site_id",m.site_id).neq("status","disabled").maybeSingle(),
   ]);
   checkAvailability(camera,zone,rights,link,agent);
   if([camera,zone,rights,link,agent].some(r=>r.error)||camera.data?.pairing_status!=="paired"||!link.data||!agent.data||
    !zone.data||zone.data.zone_type!=="service"||!validPolygon(zone.data.polygon)||!rights.data)continue;
   const active=rights.data.monitoring_allowed===true&&rights.data.plan_code==="intensive"&&rights.data.clip_enabled===true;
   const historicalWindow=readHistorical&&rights.data.monitoring_allowed===false
    ?await loadHistoricalEvidenceWindow(admin,scope.organizationId,b.camera_id,now):null;
   if(!active&&historicalWindow?.plan_code!=="intensive")continue;
   const profile=await admin.from("camera_profiles").select("id").eq("id",zone.data.camera_profile_id)
    .eq("organization_id",scope.organizationId).eq("camera_id",b.camera_id).eq("is_active",true).maybeSingle();
   checkAvailability(profile);
   if(profile.error)continue;
   // The binding's zone_id is a stable terminal identity. The current
   // profile may contain a newer polygon with the same unambiguous label.
   // Never use this lookup to reinterpret an already issued clip.
   let effectiveProfile=profile.data?.id,effectivePolygon=zone.data.polygon;
   if(!effectiveProfile){
    const mapped=await admin.rpc("pdv_active_local_zone",{p_org:scope.organizationId,p_camera:b.camera_id,p_anchor:b.zone_id});
    checkAvailability(mapped);
    if(strictAvailability&&!Array.isArray(mapped.data))throw new Error("pdv_grant_unavailable");
    if(mapped.error||!Array.isArray(mapped.data)||mapped.data.length!==1)continue;
    effectiveProfile=mapped.data[0]?.profile_id;
    effectivePolygon=mapped.data[0]?.polygon;
   }
   let checkedZone:ReturnType<typeof parseTemporalZone>;
   try{checkedZone=parseTemporalZone(String(effectiveProfile),String(b.zone_id),effectivePolygon);}catch{continue;}
   if(historicalWindow){
    const start=Math.max(Date.parse(m.activated_at),Date.parse(historicalWindow.period_start));
    const end=Date.parse(historicalWindow.capture_end);
    if(!Number.isFinite(start)||start>=end)continue;
    out.push({organizationId:scope.organizationId,agentId:m.agent_id,moduleId:m.id,provider:m.provider,
      branchCode:m.branch_code,terminalId:b.terminal_id,cameraId:b.camera_id,zoneId:b.zone_id,
      captureStartedAt:new Date(start).toISOString(),captureEndsAt:historicalWindow.capture_end,
      salesVisibleFrom:m.sales_visible_from,historicalWindow:{...historicalWindow,period_start:new Date(start).toISOString()}});
    continue;
   }
   let periodStart=Date.parse(rights.data.period_starts_at??"");
   // An early confirmed payment may roll the subscription forward while
   // monitoring is still authorized under the already granted courtesy.
   // Bridge only that verified managed-monthly transition, not arbitrary
   // future subscriptions. Keep invoice dates and the current entitlement.
   if(rights.data.access_source==="subscription"&&Number.isFinite(periodStart)&&periodStart>now-35*60000){
    const sub=await admin.from("camera_subscriptions").select("metadata,status,current_period_start,current_period_end")
      .eq("organization_id",scope.organizationId).eq("camera_id",b.camera_id).eq("status","active").maybeSingle();
    checkAvailability(sub);
    const meta=sub.data?.metadata;
    if(!sub.error&&meta?.source==="managed_monthly"&&typeof meta.lastInvoiceId==="string"&&uuid.test(meta.lastInvoiceId)&&
       Date.parse(meta.courtesy_until??"")===periodStart&&Date.parse(sub.data?.current_period_start??"")===periodStart&&
       Date.parse(sub.data?.current_period_end??"")===Date.parse(rights.data.period_ends_at??"")){
     const invoice=await admin.from("billing_invoices").select("status,paid_at,service_period_start,service_period_end")
       .eq("organization_id",scope.organizationId).eq("id",meta.lastInvoiceId).eq("status","paid").maybeSingle();
     checkAvailability(invoice);
     if(!invoice.error&&invoice.data&&Date.parse(invoice.data.paid_at??"")<=now&&
        Date.parse(invoice.data.service_period_start)===periodStart&&
        Date.parse(invoice.data.service_period_end)===Date.parse(rights.data.period_ends_at??"")){
      const pix=await admin.from("billing_pix_payments").select("id").eq("organization_id",scope.organizationId)
        .eq("invoice_id",meta.lastInvoiceId).eq("status","confirmed").limit(1);
      checkAvailability(pix);
      const visible=Date.parse(m.sales_visible_from??"");
      if(!pix.error&&pix.data?.length&&Number.isFinite(visible)&&visible<=now&&visible<periodStart)
        periodStart=Math.max(Date.parse(m.activated_at),visible);
     }
    }
   }
   const start=Math.max(Date.parse(m.activated_at),periodStart);
   const end=Date.parse(rights.data.access_source==="trial"?rights.data.capture_ends_at??"":rights.data.access_source==="grace_period"?rights.data.grace_ends_at??"":rights.data.period_ends_at??"");
   if(!Number.isFinite(start)||!Number.isFinite(end)||start>now||end<=now)continue;
   out.push({organizationId:scope.organizationId,agentId:m.agent_id,moduleId:m.id,provider:m.provider,
    branchCode:m.branch_code,terminalId:b.terminal_id,cameraId:b.camera_id,zoneId:b.zone_id,
    captureStartedAt:new Date(start).toISOString(),captureEndsAt:new Date(end).toISOString(),salesVisibleFrom:m.sales_visible_from,
    ...(strictAvailability?{captureProfile:{profileId:checkedZone.context.profileId,revision:checkedZone.context.polygonHash}}:{})});
  }
  return out;
 }catch(error){if(strictAvailability)throw error;return [];}
}
export async function buildLocalPdvQueueRows(admin:SupabaseClient,grants:readonly LocalBinding[],now=Date.now()){
 const rows=[];
 for(const g of grants){
  if(g.provider!=="syndata")continue; // Onii fiscal data arrives after the buffer expires.
  const from=new Date(Math.max(now-35*60000,Date.parse(g.captureStartedAt),Date.parse(g.salesVisibleFrom??g.captureStartedAt))).toISOString();
  const receipts=await admin.from("agent_pdv_receipts").select("module_id,sale_id,terminal_id,revision,receipt")
    .eq("module_id",g.moduleId).eq("terminal_id",g.terminalId).gte("sale_received_at",from)
    .lte("sale_received_at",new Date(now-2000).toISOString()).order("sale_received_at",{ascending:false}).limit(150);
  if(receipts.error||!receipts.data)continue;
  for(const row of receipts.data){
   const planned=planLocalPdvReceiptClips([{id:g.moduleId,provider:g.provider,branch_code:g.branchCode},row,
    [{module_id:g.moduleId,terminal_id:g.terminalId,camera_id:g.cameraId,zone_id:g.zoneId}]],g,now);
   for(const p of planned.parts)rows.push({
    organization_id:g.organizationId,local_module_id:g.moduleId,agent_id:g.agentId,camera_id:g.cameraId,zone_id:g.zoneId,
    branch_code:g.branchCode,terminal_id:g.terminalId,sale_id:p.saleId,part_index:p.partIndex,part_count:p.partCount,
    requested_start_at:p.clipStartsAt,requested_end_at:p.clipEndsAt,estimated_start:p.estimatedStart,
    status:"pending",expires_at:new Date(Date.parse(p.clipEndsAt)+7*86400_000).toISOString()
   });
  }
 }
 return rows;
}
export function localGrantMatches(grants:readonly LocalBinding[],row:{local_module_id?:string|null;camera_id:string;zone_id:string;branch_code:string;terminal_id:string}){
 return !!row.local_module_id&&grants.some(g=>g.moduleId===row.local_module_id&&g.cameraId===row.camera_id&&
   g.zoneId===row.zone_id&&g.branchCode===row.branch_code&&g.terminalId===row.terminal_id);
}

/** Revalidate the exact local sale and current grant before signing media.
 * The route must have already resolved the authenticated customer's org.
 */
export async function authorizeLocalPdvClip(admin:SupabaseClient,organizationId:string,clip:{
 local_module_id:string;agent_id:string;camera_id:string;zone_id:string;branch_code:string;terminal_id:string;sale_id:string;provider?:"syndata"|"onii";
}):Promise<boolean>{
 try{
  const grants=await loadLocalPdvCaptureGrants(admin,{organizationId,agentId:clip.agent_id,cameraIds:[clip.camera_id],includeOnii:true});
  const grant=grants.find(g=>localGrantMatches([g],clip)&&(!clip.provider||g.provider===clip.provider));
  if(!grant)return false;
  const receipt=await admin.from("agent_pdv_receipts").select("sale_received_at").eq("module_id",grant.moduleId)
   .eq("sale_id",clip.sale_id).eq("terminal_id",grant.terminalId).maybeSingle();
  if(receipt.error||!receipt.data)return false;
  const paid=Date.parse(receipt.data.sale_received_at);
  return Number.isFinite(paid)&&(!grant.salesVisibleFrom||paid>=Date.parse(grant.salesVisibleFrom));
 }catch{return false;}
}


// ONLY for authenticated GETs of already-ready fiscal media. No grants are
// returned to a caller and no capture, inference or recovery is enabled.
export async function authorizeLocalPdvClipForRead(admin:SupabaseClient,organizationId:string,clip:{
 local_module_id:string;agent_id:string;camera_id:string;zone_id:string;branch_code:string;terminal_id:string;sale_id:string;
 requested_start_at:string;requested_end_at:string;ready_at:string|null;expires_at:string;
},now=Date.now()):Promise<number|null>{
 try{
  const grants=await loadLocalPdvGrants(admin,{organizationId,agentId:clip.agent_id,cameraIds:[clip.camera_id],includeOnii:true},now,true);
  const grant=grants.find(g=>localGrantMatches([g],clip));
  if(!grant)return null;
  const receipt=await admin.from("agent_pdv_receipts").select("sale_received_at").eq("module_id",grant.moduleId)
   .eq("sale_id",clip.sale_id).eq("terminal_id",grant.terminalId).maybeSingle();
  if(receipt.error||!receipt.data)return null;
  const paid=Date.parse(receipt.data.sale_received_at);
  if(!Number.isFinite(paid)||(grant.salesVisibleFrom&&!(paid>=Date.parse(grant.salesVisibleFrom))))return null;
  if(grant.historicalWindow)return historicalClipDeadline(grant.historicalWindow,clip,receipt.data.sale_received_at,now);
  return Date.parse(clip.expires_at)>now?Date.parse(clip.expires_at):null;
 }catch{return null;}
}
