import type { SupabaseClient } from "@supabase/supabase-js";
import { privacySchema } from "./policy";

function checked<T>(r:{data:T;error:unknown}){if(r.error)throw Error("customer_report_unavailable");return r.data;}
/** No AI calls, images, credentials or copies of event descriptions in reports. */
export async function refreshReports(db:SupabaseClient,org:string){
 const cameras=checked(await db.from("cameras").select("id,name,last_seen_at,health_intelligence_enabled,health_status,health_last_observed_at,health_observation_interval_seconds,pairing_status").eq("organization_id",org).eq("source_kind","live_camera").order("name").limit(1000))??[];
 if(cameras.length===1000)throw Error("customer_report_requires_review");
 const installation=checked(await db.from("customer_service_installations").select("privacy_details").eq("organization_id",org).maybeSingle());
 const privacy=privacySchema.safeParse(installation?.privacy_details);
 const issues=checked(await db.from("camera_health_incidents").select("camera_id,incident_type").eq("organization_id",org).in("status",["observing","open"]).limit(1000))??[];
 if(issues.length===1000)throw Error("customer_report_requires_review");
 const first=checked(await db.from("capture_sessions").select("started_at,camera:cameras!inner(source_kind)").eq("organization_id",org).eq("camera.source_kind","live_camera").gt("frames_observed",0).order("started_at").limit(1).maybeSingle());
 const now=new Date();
 // Activation notification promises BOTH materials; only prepare after real capture and completed kit details.
 if(first&&privacy.success&&cameras.length){
  checked(await db.from("customer_service_reports").upsert({organization_id:org,kind:"activation",payload:{version:1,generatedAt:now.toISOString(),cameras:cameras.map(c=>({id:c.id,name:c.name,lastSeenAt:c.last_seen_at,paired:c.pairing_status==="paired",healthEnabled:c.health_intelligence_enabled,healthStatus:!c.health_intelligence_enabled?"not_assessed":(!c.health_last_observed_at||now.getTime()-Date.parse(c.health_last_observed_at)>Math.max(Number(c.health_observation_interval_seconds??300)*2,600)*1000)?"offline":c.health_status,healthObservedAt:c.health_last_observed_at,issues:issues.filter(h=>h.camera_id===c.id).map(h=>h.incident_type)})),privacy:privacy.data}}, {onConflict:"organization_id,kind",ignoreDuplicates:true}));
 }
 if(!first)return;
 const start=new Date(first.started_at),end=new Date(start.getTime()+7*86400000);
 if(end>now||!cameras.length)return;
 const prior=checked(await db.from("customer_service_reports").select("id").eq("organization_id",org).eq("kind","first_week").maybeSingle());
 if(prior)return;
 const counts=checked(await db.rpc("customer_service_week_counts",{p_org:org,p_start:start.toISOString(),p_end:end.toISOString()}));
 checked(await db.from("customer_service_reports").upsert({organization_id:org,kind:"first_week",period_start:start.toISOString(),period_end:end.toISOString(),payload:{version:1,generatedAt:now.toISOString(),cameras:counts,retentionNotice:"Resumo dos registros ainda disponíveis. Sessões podem se sobrepor e não comprovam cobertura contínua. Ausência de registros não comprova ausência de acontecimentos."}},{onConflict:"organization_id,kind",ignoreDuplicates:true}));
}
