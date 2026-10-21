"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireCustomerServiceOperator } from "@/src/customer-service/operator";
import { createAdminClient } from "@/src/lib/supabase/admin";
export async function completeAssistedInstallation(form:FormData){
 const user=await requireCustomerServiceOperator();
 if(process.env.MONITORIA_CUSTOMER_SERVICE_ENABLED!=="true"||form.get("confirmed")!=="on")return;
 const id=z.string().uuid().safeParse(form.get("organization_id"));if(!id.success)return;
 const db=createAdminClient();
 const report=await db.from("customer_service_reports").select("id").eq("organization_id",id.data).eq("kind","activation").maybeSingle();
 if(report.error||!report.data)return;
 const {error}=await db.from("customer_service_installations").update({completed_by:user.id,completed_at:new Date().toISOString(),updated_at:new Date().toISOString()}).eq("organization_id",id.data).eq("mode","assisted").is("completed_at",null);
 if(error)return;
 revalidatePath("/dashboard/admin/customers/entregas");
}
