/** Existing MonitorIA session, selected organization, camera/Agent/profile
 * entitlement and approved module terminal gate. No write, no credential handling, no
 * historical remap, no authorization derived from the catalog. */
import "server-only";
import {createClient} from "@/src/lib/supabase/server";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {getCurrentOrganization} from "@/src/lib/dashboard-data";
import {parseTemporalZone} from "./temporal-zone";
import type {RubiBindings,CheckBinding,CheckPrincipal} from "./rubi-visit-authority";
import type {VisitScope} from "./rubi-visit-r2-contract";
const parse=(s:unknown)=>typeof s==="string"?Date.parse(s):NaN;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
type Entitlement={monitoring_allowed:boolean;plan_code:string;clip_enabled:boolean;access_source:string;
 period_starts_at:string|null;period_ends_at:string|null;capture_ends_at:string|null;grace_ends_at:string|null};
/** Conservative current entitlement only. Do not make up an historical grant,
 * courtesy transition, or assume plan on GERAL; explicit configured plan. */
export function rubiCurrentDeadline(rights:Entitlement,plan:string,captureStart:number,now:number){
 if(rights.monitoring_allowed!==true||rights.clip_enabled!==true||rights.plan_code!==plan)return null;
 const start=parse(rights.period_starts_at);
 const end=parse(rights.access_source==="trial"?rights.capture_ends_at:rights.access_source==="grace_period"?rights.grace_ends_at:
  rights.access_source==="subscription"?rights.period_ends_at:null);
 return Number.isFinite(start)&&Number.isFinite(end)&&start<=captureStart&&captureStart<=now&&end>now?end:null;
}
export function rubiLivePrincipal(organizationId:string):CheckPrincipal{
 return async(principal,signal)=>{
  if(signal.aborted||!uuid.test(principal))return null;
  try{
   const client=await createClient();
   // Ask Auth server for the current user; do not treat a local JWT signature
   // alone as evidence of an active account. Session revocation semantics of
   // deployed Auth must still be qualified, including still-valid JWTs.
   const [user,claims]=await Promise.all([client.auth.getUser(),client.auth.getClaims()]);
   const c=claims.data?.claims,exp=typeof c?.exp==="number"?c.exp*1000:NaN;
   if(user.error||claims.error||user.data.user?.id!==principal||c?.sub!==principal||
    typeof c?.session_id!=="string"||!uuid.test(c.session_id)||!Number.isSafeInteger(exp)||exp<=Date.now()||signal.aborted)return null;
   const org=await getCurrentOrganization(principal);
   return !signal.aborted&&org?.id===organizationId&&exp>Date.now()?exp:null;
  }catch{return null;}
 };
}
export function rubiLiveBinding(scope:readonly VisitScope[],bindings:RubiBindings):CheckBinding{
 return async(a,outer)=>{
  if(a.expected.length!==2||a.expected.some((x,i)=>x.object.camera!==scope[i]?.camera||x.object.organization!==bindings.organizationId))return null;
  return rubiLiveCaptureScope(scope,bindings,a.expected[0].captureStartMs,outer);
 };
}
/** Same live tenant, cameras, entitlement and fiscal linkage for preservation;
 * the supplied observed boundary is only a conservative scope filter, not
 * a verified civil capture instant or a synthetic visit. */
export async function rubiLiveCaptureScope(scope:readonly VisitScope[],bindings:RubiBindings,capture:number,outer:AbortSignal){
  try{
   if(process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED!=="true"||scope.length!==2||outer.aborted)return null;
   const signal=AbortSignal.any([outer,AbortSignal.timeout(5000)]);
   const now=Date.now(),org=bindings.organizationId,site=bindings.siteId;
   const cams=scope.map(s=>s.camera),agents=[...new Set(bindings.cameras.map(c=>c.agentId))],profiles=bindings.cameras.map(c=>c.profileId);
   if(cams[0]===cams[1]||scope.some(s=>s.organization!==org)||!Number.isSafeInteger(capture)||capture<=0)return null;
   const admin=createAdminClient();
   // Bounded set queries rather than one query per clip. The fields are
   // the same ones used by local-receipt-clip-queue and onii-screen.sql.
   const [g,m,t,z,c,p,r,l,ag]=await Promise.all([
    admin.from("pdv_temporal_gates").select("enabled").eq("organization_id",org).abortSignal(signal).maybeSingle(),
    admin.from("agent_pdv_modules").select("id,agent_id,site_id,organization_id,provider,branch_code,activated_at,sales_visible_from")
     .eq("id",bindings.moduleId).eq("organization_id",org).eq("site_id",site).eq("enabled",true).eq("paused",false).abortSignal(signal).maybeSingle(),
    admin.from("agent_pdv_terminals").select("module_id,terminal_id,camera_id,zone_id").eq("module_id",bindings.moduleId)
     .eq("terminal_id",bindings.terminalId).abortSignal(signal).maybeSingle(),
    admin.from("camera_zones").select("camera_profile_id,zone_type,polygon").eq("id",bindings.zoneId).eq("organization_id",org).abortSignal(signal).maybeSingle(),
    admin.from("cameras").select("id,pairing_status").eq("organization_id",org).eq("site_id",site).in("id",cams).limit(3).abortSignal(signal),
    admin.from("camera_profiles").select("id,camera_id").eq("organization_id",org).eq("is_active",true).in("camera_id",cams).in("id",profiles).limit(3).abortSignal(signal),
    admin.from("camera_entitlements").select("camera_id,monitoring_allowed,plan_code,clip_enabled,access_source,period_starts_at,period_ends_at,capture_ends_at,grace_ends_at")
     .eq("organization_id",org).in("camera_id",cams).limit(3).abortSignal(signal),
    admin.from("agent_cameras").select("agent_id,camera_id").in("agent_id",agents).in("camera_id",cams).eq("enabled",true).limit(5).abortSignal(signal),
    admin.from("agents").select("id").eq("organization_id",org).eq("site_id",site).neq("status","disabled").in("id",agents).limit(3).abortSignal(signal)
   ]);
   if(signal.aborted||[g,m,t,z,c,p,r,l,ag].some(v=>v.error)||g.data?.enabled!==true||!m.data||!t.data||!z.data||
    m.data.provider!==(bindings.provider??"onii")||m.data.agent_id!==bindings.cameras[1].agentId||m.data.branch_code!==bindings.branchCode||
    t.data.camera_id!==cams[1]||t.data.zone_id!==bindings.zoneId||z.data.zone_type!=="service"||
    z.data.camera_profile_id!==bindings.cameras[1].profileId||!c.data||!p.data||!r.data||!l.data||!ag.data||
    c.data.length!==2||p.data.length!==2||r.data.length!==2||l.data.length!==2||ag.data.length!==agents.length)return null;
   if(parseTemporalZone(bindings.cameras[1].profileId,bindings.zoneId,z.data.polygon).context.polygonHash!==bindings.zonePolygonHash)return null;
   const activated=parse(m.data.activated_at),visible=parse(m.data.sales_visible_from);
   if(!Number.isFinite(activated)||activated>capture||m.data.sales_visible_from!==null&&(!Number.isFinite(visible)||visible>capture))return null;
   let deadline=Number.MAX_SAFE_INTEGER;
   for(let i=0;i<2;i++){
    const b=bindings.cameras[i],camera=c.data.filter(v=>v.id===cams[i]),profile=p.data.filter(v=>v.id===b.profileId&&v.camera_id===cams[i]),
     rights=r.data.filter(v=>v.camera_id===cams[i]),link=l.data.filter(v=>v.agent_id===b.agentId&&v.camera_id===cams[i]);
    if(camera.length!==1||camera[0].pairing_status!=="paired"||profile.length!==1||rights.length!==1||link.length!==1||
     ag.data.filter(v=>v.id===b.agentId).length!==1)return null;
    const end=rubiCurrentDeadline(rights[0],b.planCode,capture,now);if(end===null)return null;deadline=Math.min(deadline,end);
   }
   return !signal.aborted&&deadline>Date.now()?deadline:null;
  }catch{return null;}
}
