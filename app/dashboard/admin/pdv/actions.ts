"use server";

import { requireInternalOperator } from "@/src/lib/internal-operator";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Configuration, Provision } from "@/src/lib/pdv-module-config";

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

export async function provisionPdv(form:FormData) {
  const actor=await requireInternalOperator();
  if(process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED!=="true") redirect(path+"?result=disabled");
  const p=Provision.safeParse({agentId:form.get("agentId"),branch:form.get("branch")});
  if(!p.success) redirect(path+"?result=invalid");
  const {error}=await createAdminClient().rpc("agent_pdv_provision",{
    p_agent:p.data.agentId,p_branch:p.data.branch,p_actor:actor.id,
  });
  if(error) redirect(path+"?result=conflict");
  revalidatePath(path);
  redirect(path+"?result=saved");
}

export async function configurePdv(form:FormData) {
  const actor=await requireInternalOperator();
  if(process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED!=="true") redirect(path+"?result=disabled");
  const bindings=[];
  const sessions=new Map<string,string>();
  for(const i of [1,2]) {
    const terminal=form.get("terminal"+i), pair=form.get("zone"+i);
    const rawSessions=form.get("sessions"+i);
    if(!terminal&&!pair&&!rawSessions&&i===2)continue;
    if(typeof pair!=="string")redirect(path+"?result=invalid");
    const parts=pair.split(":");
    if(parts.length!==2)redirect(path+"?result=invalid");
    bindings.push({terminalId:terminal,cameraId:parts[0],zoneId:parts[1]});
    if(rawSessions) {
      if(typeof rawSessions!=="string"||typeof terminal!=="string"||rawSessions.length>180)redirect(path+"?result=invalid");
      for(const part of rawSessions.split(",")) {
        const session=part.trim();
        if(sessions.has(session))redirect(path+"?result=invalid");
        sessions.set(session,terminal.trim());
      }
    }
  }
  const p=Configuration.safeParse({moduleId:form.get("moduleId"),revision:form.get("revision"),
    host:form.get("host"),port:form.get("port"),database:form.get("database"),driver:form.get("driver"),
    charset:form.get("charset"),pollSeconds:form.get("pollSeconds"),bindings,
    ...(sessions.size?{sessionTerminalMap:Object.fromEntries(sessions)}:{})});
  if(!p.success)redirect(path+"?result=invalid");
  const {moduleId,revision,bindings:validated,...settings}=p.data;
  const admin=createAdminClient();
  const {data:module,error}=await admin.from("agent_pdv_modules").select("id,organization_id,site_id,provider")
    .eq("id",moduleId).maybeSingle();
  if(error||!module||module.provider!=="syndata")redirect(path+"?result=unavailable");
  const {error:rpcError}=await admin.rpc("agent_pdv_configure",{
    p_module:module.id,p_org:module.organization_id,p_site:module.site_id,p_expected_revision:revision,
    p_config:{...settings,adapterRevision:"pilot-1"},p_bindings:validated,p_actor:actor.id,
  });
  if(rpcError)redirect(path+"?result=conflict");
  revalidatePath(path);
  redirect(path+"?result=saved");
}
