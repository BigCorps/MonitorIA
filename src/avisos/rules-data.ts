import { createClient } from "@/src/lib/supabase/server";
import { getAssistantBalance } from "@/src/lib/assistant-commercial-data";
import { getAvisoKind } from "./rule-catalog";

export type AvisoRuleRow = {
  id:string; name:string; alert_code:string; source_kind:string; camera_id:string|null;
  channel:"push"|"sms"|"whatsapp"; status:"draft"|"paused"; camera_scope:"all"|"camera";
  cooldown_minutes:number; daily_limit:number; monthly_credit_limit:number; created_at:string;
};
export type AvisoDispatchRow = {
  id:string; rule_id:string|null; channel:string; status:string; source_kind:string;
  created_at:string; reason_code:string|null; credit_usage_event_id:string|null;
};
export type RecentAvisoCandidate = {
  id: string; code: string; title: string; cameraId: string | null;
  source: "intelligent" | "operational"; happenedAt: string;
};
export type AvisosWorkspace = {
  schemaReady:boolean; configurationEnabled:boolean; balance:{remaining:number|null; unlimited:boolean};
  cameras:{id:string;name:string}[]; rules:AvisoRuleRow[]; history:AvisoDispatchRow[];
  recentCandidates:RecentAvisoCandidate[];
  spendingLimits:{monthlyCreditCap:number;dailyPaidMessageCap:number};
};
function schemaMissing(code?: string) { return code === "42P01" || code === "PGRST205"; }
export async function getAvisosWorkspace(organizationId:string):Promise<AvisosWorkspace> {
  const client = await createClient();
  const since = new Date(Date.now()-7*24*60*60*1000).toISOString();
  const [balance, cameras, rules, history, intelligent, operational, limits] = await Promise.all([
    getAssistantBalance(organizationId),
    client.from("cameras").select("id,name").eq("organization_id",organizationId).order("name"),
    client.from("aviso_rules").select("id,name,alert_code,source_kind,camera_id,camera_scope,channel,status,cooldown_minutes,daily_limit,monthly_credit_limit,created_at")
      .eq("organization_id",organizationId).order("created_at",{ascending:false}).limit(80),
    client.from("aviso_dispatches").select("id,rule_id,channel,status,source_kind,created_at,reason_code,credit_usage_event_id")
      .eq("organization_id",organizationId).order("created_at",{ascending:false}).limit(100),
    client.from("intelligent_alerts").select("id,alert_code,title,camera_id,observed_at,created_at")
      .eq("organization_id",organizationId).gte("created_at",since).order("created_at",{ascending:false}).limit(15),
    client.from("operational_alerts").select("id,alert_code,title,camera_id,created_at")
      .eq("organization_id",organizationId).gte("created_at",since).order("created_at",{ascending:false}).limit(15),
    client.from("aviso_organization_limits").select("monthly_credit_cap,daily_paid_message_cap")
      .eq("organization_id",organizationId).maybeSingle(),
  ]);
  if(cameras.error)throw Error("avisos_cameras_unavailable");
  if(intelligent.error||operational.error)throw Error("avisos_recent_activity_unavailable");
  const recentCandidates:RecentAvisoCandidate[]=[
    ...(intelligent.data??[]).map(a=>({
      id:String(a.id),code:String(a.alert_code),title:String(a.title),
      cameraId:a.camera_id?String(a.camera_id):null,
      source:"intelligent" as const,happenedAt:String(a.observed_at??a.created_at),
    })),
    ...(operational.data??[]).map(a=>({
      id:String(a.id),code:String(a.alert_code),title:String(a.title),
      cameraId:a.camera_id?String(a.camera_id):null,
      source:"operational" as const,happenedAt:String(a.created_at),
    })),
  ].filter(a=>getAvisoKind(a.code)!==null)
    .sort((a,b)=>Date.parse(b.happenedAt)-Date.parse(a.happenedAt)).slice(0,8);
  if(rules.error && !schemaMissing(rules.error.code))throw Error("avisos_rules_unavailable");
  if(history.error && !schemaMissing(history.error.code))throw Error("avisos_history_unavailable");
  if(limits.error && !schemaMissing(limits.error.code))throw Error("avisos_limits_unavailable");
  const ready = !rules.error && !history.error && !limits.error;
  return {
    schemaReady:ready, configurationEnabled:ready && process.env.MONITORIA_AVISOS_RULE_CONFIG_ENABLED === "true",
    balance:{remaining:balance.totalRemaining,unlimited:balance.unlimited},
    cameras:(cameras.data??[]).map(x=>({id:String(x.id),name:String(x.name)})),
    rules:ready?(rules.data??[]) as AvisoRuleRow[]:[],
    history:ready?(history.data??[]) as AvisoDispatchRow[]:[],
    recentCandidates,
    spendingLimits:{monthlyCreditCap:Number(limits.data?.monthly_credit_cap??0),dailyPaidMessageCap:Number(limits.data?.daily_paid_message_cap??0)},
  };
}
