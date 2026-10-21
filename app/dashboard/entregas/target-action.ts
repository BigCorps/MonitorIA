"use server";
import { z } from "zod";
import { redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { createClient } from "@/src/lib/supabase/server";
export async function openServiceTarget(form:FormData){
 const user=await requireAuthenticatedUser();
 const input=z.object({id:z.string().uuid(),kind:z.enum(["invoice","report"])}).safeParse({id:form.get("id"),kind:form.get("kind")});
 if(!input.success)redirect("/dashboard");
 const {id,kind}=input.data,db=await createClient();
 const row=await db.from(kind==="invoice"?"billing_invoices":"customer_service_reports").select("organization_id").eq("id",id).maybeSingle();
 if(row.error||!row.data)redirect("/dashboard");
 const member=await db.from("organization_members").select("role").eq("organization_id",row.data.organization_id).eq("user_id",user.id).maybeSingle();
 if(member.error||!member.data||!["owner","admin"].includes(member.data.role))redirect("/dashboard");
 const selected=await db.rpc("aviso_select_organization",{p_organization:row.data.organization_id});
 if(selected.error||selected.data!==row.data.organization_id)redirect("/dashboard/avisos");
 redirect(kind==="invoice"?"/dashboard/billing?invoice="+id:"/dashboard/entregas?report="+id);
}
