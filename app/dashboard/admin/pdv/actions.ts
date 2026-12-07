"use server";

import { requireInternalOperator } from "@/src/lib/internal-operator";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";

const path = "/dashboard/admin/pdv";
const Action = z.object({
  moduleId:z.string().uuid(),
  revision:z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  operation:z.enum(["pause","resume"]),
});
export async function setPdvPaused(form: FormData) {
  const actor=await requireInternalOperator();
  if(process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED!=="true") redirect(path+"?result=disabled");
  const result=Action.safeParse({moduleId:form.get("moduleId"),revision:form.get("revision"),operation:form.get("operation")});
  if(!result.success) redirect(path+"?result=invalid");
  const admin=createAdminClient();
  const input=result.data;
  // The client cannot provide or override organization or site.
  const {data:module,error}=await admin.from("agent_pdv_modules").select("id,organization_id,site_id")
    .eq("id",input.moduleId).maybeSingle();
  if(error||!module) redirect(path+"?result=unavailable");
  const {error:rpcError}=await admin.rpc("agent_pdv_set_paused",{
    p_module:module.id,p_org:module.organization_id,p_site:module.site_id,
    p_expected_revision:input.revision,p_paused:input.operation==="pause",p_actor:actor.id,
  });
  if(rpcError) redirect(path+"?result=conflict");
  revalidatePath(path);
  redirect(path+"?result=saved");
}
