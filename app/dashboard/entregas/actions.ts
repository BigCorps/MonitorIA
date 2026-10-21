"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { createClient } from "@/src/lib/supabase/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { privacySchema } from "@/src/customer-service/policy";
import { refreshReports } from "@/src/customer-service/reports";

async function context(){
 const user=await requireAuthenticatedUser();
 const client=await createClient();
 const session=await client.rpc("aviso_select_organization");
 if(session.error)redirect("/login?next=%2Fdashboard%2Fentregas");
 const org=await getCurrentOrganization(user.id);
 if(!org||!["owner","admin"].includes(org.role))redirect("/dashboard");
 if(process.env.MONITORIA_CUSTOMER_SERVICE_ENABLED!=="true")redirect("/dashboard/entregas?result=unavailable");
 return {user,org,db:createAdminClient()};
}
export async function savePreferences(form:FormData){
 const {user,org,db}=await context();
 const name=String(form.get("name")??"").replace(/[\u0000-\u001f\u007f]/g," ").trim().slice(0,80)||"responsável";
 const {error}=await db.rpc("customer_service_set_preferences",{p_org:org.id,p_user:user.id,p_billing:form.get("billing")==="on",p_deliveries:form.get("deliveries")==="on",p_name:name});
 revalidatePath("/dashboard/entregas");
 redirect("/dashboard/entregas?result="+(error?(error.message.includes("verified_phone_required")?"phone":"error"):"saved"));
}
export async function savePrivacy(form:FormData){
 const {org,db}=await context();
 const parsed=privacySchema.safeParse(Object.fromEntries(["controller","contact","purpose","areas","access","retention"].map(k=>[k,form.get(k)])));
 if(!parsed.success)redirect("/dashboard/entregas?result=privacy");
 // Privacy edits never overwrite the installation's recorded completion.
 const old=await db.from("customer_service_installations").select("mode").eq("organization_id",org.id).maybeSingle();
 if(old.error)redirect("/dashboard/entregas?result=error");
 const {error}=await db.from("customer_service_installations").upsert({organization_id:org.id,mode:old.data?.mode??"self_service",privacy_details:parsed.data,updated_at:new Date().toISOString()},{onConflict:"organization_id"});
 if(error)redirect("/dashboard/entregas?result=error");
 // First report is immutable; live kit remains editable, with original version in the activation report.
 try{await refreshReports(db,org.id);}catch{redirect("/dashboard/entregas?result=report");}
 revalidatePath("/dashboard/entregas");redirect("/dashboard/entregas?result=saved");
}
export async function prepareReports(){
 const {org,db}=await context();
 try{await refreshReports(db,org.id);}catch{redirect("/dashboard/entregas?result=report");}
 revalidatePath("/dashboard/entregas");redirect("/dashboard/entregas?result=saved");
}
export async function installationAction(form:FormData){
 const {user,org,db}=await context();
 const assisted=form.get("mode")==="assisted";
 if(!assisted&&form.get("confirmed")!=="on")redirect("/dashboard/entregas?result=checklist");
 const report=await db.from("customer_service_reports").select("id").eq("organization_id",org.id).eq("kind","activation").maybeSingle();
 if(report.error||(!assisted&&!report.data))redirect("/dashboard/entregas?result=checklist");
 const {error}=await db.from("customer_service_installations").upsert({organization_id:org.id,mode:assisted?"assisted":"self_service",completed_by:assisted?null:user.id,completed_at:assisted?null:new Date().toISOString(),updated_at:new Date().toISOString()},{onConflict:"organization_id"});
 revalidatePath("/dashboard/entregas");redirect("/dashboard/entregas?result="+(error?"error":"saved"));
}
