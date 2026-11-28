import "server-only";
import {requirePushActor} from "@/src/avisos/push-auth";
import {protectInstallationPreviewEnabled} from "@/src/protect/installation";
import {createClient} from "@/src/lib/supabase/server";
export async function getDailyReportHistory(org:string){
 const actor=await requirePushActor();if(actor.organizationId!==org)return [];
 const client=await createClient();
 const standard=client.rpc("daily_report_history",{p_org:org});
 const protective=protectInstallationPreviewEnabled()?client.rpc("protect_daily_report_history",{p_org:org}):null;
 const rows=await Promise.all([protective,standard]);
 type Entry={reference_date:string;updated_at:string;completeness:string};
 const entries=new Map<string,Entry>();
 for(const row of rows){
  if(!row||row.error||!Array.isArray(row.data))continue;
  for(const entry of row.data as Entry[])if(!entries.has(entry.reference_date))entries.set(entry.reference_date,entry);
 }
 return [...entries.values()].sort((a,b)=>b.reference_date.localeCompare(a.reference_date));
}
export const defaultDailyReportPreferences={enabled:true,sendAt:"08:00",includeEmptyDays:true};
export async function getDailyReportPreferences(org:string){
 const actor=await requirePushActor();if(actor.organizationId!==org)return null;
 const client=await createClient();
 const {data,error}=await client.from("daily_report_preferences").select("enabled,send_at,include_empty_days").eq("organization_id",org).eq("user_id",actor.userId).maybeSingle();
 if(error)return null;
 return data?{enabled:data.enabled===true,sendAt:String(data.send_at).slice(0,5),includeEmptyDays:data.include_empty_days===true}:defaultDailyReportPreferences;
}
