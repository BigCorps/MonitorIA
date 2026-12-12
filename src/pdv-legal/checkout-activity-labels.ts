import "server-only";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {loadIntegrationAssignmentGroups} from "./integration-assignment";
import {loadLocalCheckoutScopes} from "./local-checkout-scope";
import {activityWindow,hasCommittedWindow,observedCheckoutZones} from "./checkout-activity-policy";

type Candidate={id:string;cameraId:string};
type Row={id:string;camera_id:string;site_id:string;operational_session_id:string|null;started_at:string;ended_at:string;session_status:string|null;confidence:number|string;requires_review:boolean;human_verdict:string|null;people:unknown};
const closed=(r:Row)=>r.session_status==="completed"||r.session_status==="closed_by_inactivity";
const columns="id,camera_id,site_id,operational_session_id,started_at,ended_at,session_status,confidence,requires_review,human_verdict,people:analyzed_payload->people";
const uuid=/^[a-f0-9-]{36}$/i;

/** Display-only fiscal absence check. No new AI calls, no edits to events or
 * receipts, no loss verdict. Only exact enabled local-inference checkouts,
 * actual observed people, closed sessions and fully committed fiscal windows.
 * Re-evaluates on every page so a late receipt removes the label. */
export async function loadCheckoutActivityLabels(org:string,events:readonly Candidate[]):Promise<Set<string>>{
 const out=new Set<string>();
 if(!events.length||events.length>32||!uuid.test(org))return out;
 try{
  const db=createAdminClient(),now=Date.now(),signal=AbortSignal.timeout(4500);
  const ids=[...new Set(events.map(e=>e.id).filter(id=>uuid.test(id)))];
  const cameraIds=[...new Set(events.map(e=>e.cameraId).filter(id=>uuid.test(id)))];
  if(!ids.length||!cameraIds.length)return out;
  const workers=await db.from("pdv_local_inference_workers").select("camera_id").eq("organization_id",org).eq("enabled",true).eq("v4_enabled",true).in("camera_id",cameraIds).abortSignal(signal);
  if(workers.error||!workers.data?.length)return out;
  const enabled=[...new Set(workers.data.map(w=>w.camera_id))];
  const selected=await db.from("events").select("id,camera_id,site_id,operational_session_id,started_at,ended_at,session_status").eq("organization_id",org).is("deleted_at",null).in("id",ids).in("camera_id",enabled).abortSignal(signal);
  if(selected.error||!selected.data?.length)return out;
  const candidates=selected.data.filter(e=>e.operational_session_id&&uuid.test(e.operational_session_id)&&["completed","closed_by_inactivity"].includes(e.session_status??"")&&activityWindow(e.started_at,e.ended_at,now));
  if(!candidates.length)return out;
  const sessionIds=[...new Set(candidates.map(e=>e.operational_session_id!))];
  const [sessions,groups]=await Promise.all([
   db.from("events").select(columns).eq("organization_id",org).is("deleted_at",null).in("camera_id",enabled).in("operational_session_id",sessionIds).limit(161).abortSignal(signal),
   loadIntegrationAssignmentGroups(db,org,enabled)
  ]);
  if(sessions.error||!sessions.data||sessions.data.length>160)return out;
  const rows=sessions.data as unknown as Row[];
  const scopeMap=new Map<string,Awaited<ReturnType<typeof loadLocalCheckoutScopes>>>();
  await Promise.all(enabled.map(async camera=>{
   const row=rows.find(r=>r.camera_id===camera);
   if(row)scopeMap.set(camera,await loadLocalCheckoutScopes(db,org,camera,row.site_id,groups[camera]??[]));
  }));
  const visible=new Set(ids);
  const checks:{id:string;branch:string;terminal:string;from:string;to:string}[]=[];
  for(const sessionId of sessionIds){
   const session=rows.filter(r=>r.operational_session_id===sessionId);
   if(!session.length||session.some(r=>!closed(r)||r.requires_review||r.human_verdict==="irrelevant"))continue;
   const camera=session[0]!.camera_id,site=session[0]!.site_id;
   if(session.some(r=>r.camera_id!==camera||r.site_id!==site))continue;
   const scopes=scopeMap.get(camera)??[];
   if(!scopes.length)continue;
   const zones=new Set(scopes.flatMap(s=>s.zoneIds));
   const observed=session.filter(r=>Number(r.confidence)>=0.7).map(r=>({row:r,zones:observedCheckoutZones(r.people,zones)})).filter(r=>r.zones.size);
   const matched=scopes.filter(s=>observed.some(r=>s.zoneIds.some(z=>r.zones.has(z))));
   if(matched.length!==1)continue;
   const scope=matched[0]!;
   const last=observed.sort((a,b)=>Date.parse(b.row.ended_at)-Date.parse(a.row.ended_at)||a.row.id.localeCompare(b.row.id))[0];
   if(!last||!visible.has(last.row.id))continue;
   const starts=session.map(r=>Date.parse(r.started_at)),ends=session.map(r=>Date.parse(r.ended_at));
   if([...starts,...ends].some(t=>!Number.isFinite(t)))continue;
   const window=activityWindow(new Date(Math.min(...starts)).toISOString(),new Date(Math.max(...ends)).toISOString(),now);
   if(!window)continue;
   checks.push({id:last.row.id,branch:scope.branchId,terminal:scope.terminalId,...window});
  }
  if(checks.length>12)return out;
  // Each range is deliberately wider than the observed session; any nearby
  // fiscal operation (including cancelled/reversed) suppresses the label.
  await Promise.all(checks.map(async c=>{
   const [batches,sale]=await Promise.all([
    db.from("pdv_legal_sync_batches").select("window_from,window_to").eq("organization_id",org).eq("branch_code",c.branch).eq("state","committed").lt("window_from",c.to).gt("window_to",c.from).limit(101).abortSignal(signal),
    db.from("pdv_legal_sale_records").select("sale_id").eq("organization_id",org).eq("branch_code",c.branch).eq("terminal_id",c.terminal).or(`and(received_at.gte.${c.from},received_at.lte.${c.to}),and(opened_at.gte.${c.from},opened_at.lte.${c.to}),and(opened_at.lte.${c.to},received_at.gte.${c.from}),and(reversed_at.gte.${c.from},reversed_at.lte.${c.to})`).limit(1).abortSignal(signal)
   ]);
   if(!batches.error&&!sale.error&&batches.data&&batches.data.length<=100&&sale.data?.length===0&&hasCommittedWindow(c,batches.data))out.add(c.id);
  }));
 }catch{/* Optional classification must never hide existing events. */}
 return out;
}
