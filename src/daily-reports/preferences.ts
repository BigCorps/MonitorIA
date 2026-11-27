import "server-only";
import {requirePushActor} from "@/src/avisos/push-auth";
import {createClient} from "@/src/lib/supabase/server";
export async function getDailyReportHistory(org:string){
 const actor=await requirePushActor();if(actor.organizationId!==org)return [];
 const client=await createClient();const {data,error}=await client.rpc("daily_report_history",{p_org:org});
 if(error||!Array.isArray(data))return [];
 return data as {reference_date:string;updated_at:string;completeness:string}[];
}
export const defaultDailyReportPreferences={enabled:true,sendAt:"08:00",includeEmptyDays:true};
export async function getDailyReportPreferences(org:string){
 const actor=await requirePushActor();if(actor.organizationId!==org)return null;
 const client=await createClient();
 const {data,error}=await client.from("daily_report_preferences").select("enabled,send_at,include_empty_days").eq("organization_id",org).eq("user_id",actor.userId).maybeSingle();
 if(error)return null;
 return data?{enabled:data.enabled===true,sendAt:String(data.send_at).slice(0,5),includeEmptyDays:data.include_empty_days===true}:defaultDailyReportPreferences;
}
