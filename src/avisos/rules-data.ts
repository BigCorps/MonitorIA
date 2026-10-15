import { createClient } from "@/src/lib/supabase/server";
import { getAssistantBalance } from "@/src/lib/assistant-commercial-data";

export type AvisoRuleRow = {
  id:string; name:string; alert_code:string; source_kind:string; camera_id:string|null;
  channel:"push"|"sms"|"whatsapp"; status:"draft"|"paused";
  cooldown_minutes:number; daily_limit:number; monthly_credit_limit:number; created_at:string;
};
export type AvisoDispatchRow = {
  id:string; rule_id:string|null; channel:string; status:string; source_kind:string;
  created_at:string; reason_code:string|null; credit_usage_event_id:string|null;
};
export type AvisosWorkspace = {
  schemaReady:boolean; configurationEnabled:boolean; balance:{remaining:number|null; unlimited:boolean};
  cameras:{id:string;name:string}[]; rules:AvisoRuleRow[]; history:AvisoDispatchRow[];
};
function schemaMissing(code?: string) { return code === "42P01" || code === "PGRST205" || code === "PGRST116"; }
export async function getAvisosWorkspace(organizationId:string):Promise<AvisosWorkspace> {
  const client = await createClient();
  const [balance, cameras, rules, history] = await Promise.all([
    getAssistantBalance(organizationId),
    client.from("cameras").select("id,name").eq("organization_id",organizationId).order("name"),
    client.from("aviso_rules").select("id,name,alert_code,source_kind,camera_id,channel,status,cooldown_minutes,daily_limit,monthly_credit_limit,created_at")
      .eq("organization_id",organizationId).order("created_at",{ascending:false}).limit(80),
    client.from("aviso_dispatches").select("id,rule_id,channel,status,source_kind,created_at,reason_code,credit_usage_event_id")
      .eq("organization_id",organizationId).order("created_at",{ascending:false}).limit(100),
  ]);
  if(cameras.error)throw Error("avisos_cameras_unavailable");
  if(rules.error && !schemaMissing(rules.error.code))throw Error("avisos_rules_unavailable");
  if(history.error && !schemaMissing(history.error.code))throw Error("avisos_history_unavailable");
  const ready = !rules.error && !history.error;
  return {
    schemaReady:ready, configurationEnabled:ready && process.env.MONITORIA_AVISOS_RULE_CONFIG_ENABLED === "true",
    balance:{remaining:balance.totalRemaining,unlimited:balance.unlimited},
    cameras:(cameras.data??[]).map(x=>({id:String(x.id),name:String(x.name)})),
    rules:ready?(rules.data??[]) as AvisoRuleRow[]:[],
    history:ready?(history.data??[]) as AvisoDispatchRow[]:[],
  };
}
