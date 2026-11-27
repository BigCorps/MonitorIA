"use server";
import {redirect} from "next/navigation";
import {requirePushActor} from "@/src/avisos/push-auth";
import {createClient} from "@/src/lib/supabase/server";
import {isReportDate,reportHref} from "@/src/daily-reports/links";
export async function selectReportOrganization(form:FormData){
 const org=String(form.get("org")??""),date=String(form.get("date")??"");
 const href=reportHref(org,date);
 const client=await createClient();
 const {data,error}=await client.rpc("aviso_select_organization",{p_organization:org});
 if(error||data!==org)throw Error("Não foi possível selecionar esta organização.");
 redirect(href);
}
export async function saveDailyReportPreferences(form:FormData){
 const actor=await requirePushActor();
 const org=String(form.get("org")??""),date=String(form.get("date")??""),sendAt=String(form.get("sendAt")??"");
 if(actor.organizationId!==org||!isReportDate(date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(sendAt))throw Error("Configuração inválida.");
 const client=await createClient();
 const {error}=await client.from("daily_report_preferences").upsert({organization_id:org,user_id:actor.userId,enabled:form.get("enabled")==="on",send_at:sendAt+":00",include_empty_days:form.get("includeEmptyDays")==="on",updated_at:new Date().toISOString()},{onConflict:"organization_id,user_id"});
 if(error)throw Error("Não foi possível salvar suas preferências.");
 redirect(reportHref(org,date)+"&saved=1");
}
