"use server";
import {revalidatePath} from "next/cache";
import {z} from "zod";
import {requireInternalOperator} from "@/src/lib/internal-operator";
import {createAdminClient} from "@/src/lib/supabase/admin";
const schema=z.object({id:z.string().uuid(),status:z.enum(["new","contacted","qualified","closed"])});
export async function changeLeadStatus(data:FormData){
 await requireInternalOperator();
 if(process.env.MONITORIA_LEAD_QUALIFICATION_ENABLED!=="true")return;
 const parsed=schema.safeParse({id:data.get("id"),status:data.get("status")});
 if(!parsed.success)return;
 const client=createAdminClient();
 const {error}=await client.from("marketing_lead_qualifications")
  .update({lead_status:parsed.data.status,updated_at:new Date().toISOString()})
  .eq("id",parsed.data.id);
 if(error)console.error("lead_status_update",error.code);
 revalidatePath("/dashboard/admin/customers/qualifications");
}
