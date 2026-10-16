import { createClient } from "@/src/lib/supabase/server";
import { getAssistantBalance } from "@/src/lib/assistant-commercial-data";
import { getAvisoKind } from "./rule-catalog";

export type AvisoRuleRow = {
  id:string; name:string; alert_code:string; source_kind:string; camera_id:string|null;
  channel:"push"|"sms"|"whatsapp"; status:"draft"|"paused"|"active"; camera_scope:"all"|"camera";
  cooldown_minutes:number; daily_limit:number; monthly_credit_limit:number; created_at:string;
};
export type AvisoDispatchRow = {
  id:string; rule_id:string|null; channel:string; status:string; source_kind:string;
  created_at:string; reason_code:string|null; credit_usage_event_id:string|null;
  evidence_receipt_id:string;recipient_user_id:string|null;
};
export type RecentAvisoCandidate = {
  id: string; code: string; title: string; cameraId: string | null;
  source: "intelligent" | "operational"; happenedAt: string;
};
export type AvisosWorkspace = {
  schemaReady:boolean; configurationEnabled:boolean;
  balance:{remaining:number|null; unlimited:boolean; available:boolean};
  cameraListAvailable:boolean; recentActivityAvailable:boolean;
  cameras:{id:string;name:string}[]; rules:AvisoRuleRow[]; history:AvisoDispatchRow[];
  recentCandidates:RecentAvisoCandidate[];
  spendingLimits:{monthlyCreditCap:number;dailyPaidMessageCap:number};
  selfRecipientRuleIds:string[]; recipientSelectionAvailable:boolean; pilotReady:boolean;
};
function schemaMissing(code?: string) { return code === "42P01" || code === "PGRST205"; }
export async function getAvisosWorkspace(organizationId:string):Promise<AvisosWorkspace> {
  const client = await createClient();
  const since = new Date(Date.now()-7*24*60*60*1000).toISOString();
  const [balance, cameras, rules, history, intelligent, operational, limits, recipients, pilot] = await Promise.all([
    getAssistantBalance(organizationId).catch(()=>null),
    client.from("cameras").select("id,name").eq("organization_id",organizationId).order("name"),
    client.from("aviso_rules").select("id,name,alert_code,source_kind,camera_id,camera_scope,channel,status,cooldown_minutes,daily_limit,monthly_credit_limit,created_at")
      .eq("organization_id",organizationId).order("created_at",{ascending:false}).limit(80),
    client.from("aviso_dispatches").select("id,rule_id,channel,status,source_kind,created_at,reason_code,credit_usage_event_id,evidence_receipt_id,recipient_user_id")
      .eq("organization_id",organizationId).order("created_at",{ascending:false}).limit(100),
    client.from("intelligent_alerts").select("id,alert_code,title,camera_id,observed_at,last_observed_at,created_at")
      .eq("organization_id",organizationId).gte("last_observed_at",since).order("last_observed_at",{ascending:false}).limit(15),
    client.from("operational_alerts").select("id,alert_code,title,camera_id,last_observed_at,created_at")
      .eq("organization_id",organizationId).gte("last_observed_at",since).order("last_observed_at",{ascending:false}).limit(15),
    client.from("aviso_organization_limits").select("monthly_credit_cap,daily_paid_message_cap")
      .eq("organization_id",organizationId).maybeSingle(),
    client.rpc("aviso_self_rule_recipients",{p_org:organizationId}),
    client.rpc("aviso_pilot_customer_ready",{p_org:organizationId}),
  ]);
  // Operational read failures must not crash the existing OneSignal panel.
  // Fail closed for rule edits and never present a missing balance as zero.
  const cameraListAvailable=!cameras.error;
  const recentActivityAvailable=!intelligent.error && !operational.error;
  const recentCandidates:RecentAvisoCandidate[]=[
    ...(intelligent.data??[]).map(a=>({
      id:String(a.id),code:String(a.alert_code),title:String(a.title),
      cameraId:a.camera_id?String(a.camera_id):null,
      source:"intelligent" as const,happenedAt:String(a.last_observed_at??a.observed_at??a.created_at),
    })),
    ...(operational.data??[]).map(a=>({
      id:String(a.id),code:String(a.alert_code),title:String(a.title),
      cameraId:a.camera_id?String(a.camera_id):null,
      source:"operational" as const,happenedAt:String(a.last_observed_at??a.created_at),
    })),
  ].filter(a=>getAvisoKind(a.code)!==null)
    .sort((a,b)=>Date.parse(b.happenedAt)-Date.parse(a.happenedAt)).slice(0,8);
  // Configuration-only rollout: the dispatch/history table belongs to the future OFF engine.
  // Missing history does not block safe draft/limits CRUD.
  const ready = !rules.error && !limits.error && cameraListAvailable;
  // Missing schema/DB failures are surfaced as unavailable, not empty success.
  const schemaPartiallyMissing=[rules.error,limits.error]
    .some(error=>error && schemaMissing(error.code));
  return {
    schemaReady:ready, configurationEnabled:ready && !schemaPartiallyMissing && process.env.MONITORIA_AVISOS_RULE_CONFIG_ENABLED === "true",
    cameraListAvailable,recentActivityAvailable,
    balance:{remaining:balance?.totalRemaining??null,unlimited:balance?.unlimited??false,available:balance!==null},
    cameras:(cameras.data??[]).map(x=>({id:String(x.id),name:String(x.name)})),
    rules:ready?(rules.data??[]) as AvisoRuleRow[]:[],
    history:ready && !history.error?(history.data??[]) as AvisoDispatchRow[]:[],
    recentCandidates,
    spendingLimits:{monthlyCreditCap:Number(limits.data?.monthly_credit_cap??0),dailyPaidMessageCap:Number(limits.data?.daily_paid_message_cap??0)},
    recipientSelectionAvailable:!recipients.error && Array.isArray(recipients.data),
    pilotReady:!pilot.error && pilot.data===true,
    selfRecipientRuleIds:!recipients.error && Array.isArray(recipients.data)
      ? recipients.data.filter((id):id is string=>typeof id==="string" && /^[0-9a-f-]{36}$/i.test(id)) : [],
  };
}
