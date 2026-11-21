"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/src/lib/supabase/server";
import { requirePushActor } from "@/src/avisos/push-auth";
import { AvisoRuleInput, getAvisoKind } from "@/src/avisos/rule-catalog";

/** This gate controls rule drafts only, NOT OneSignal enrollment or delivery. */
async function authorizedEditor() {
  if(process.env.MONITORIA_AVISOS_RULE_CONFIG_ENABLED !== "true")
    throw Error("A configuração de avisos ainda aguarda homologação.");
  const actor = await requirePushActor(); // MFA + one unambiguous membership, fail closed.
  const supabase = await createClient();
  const {data: org,error} = await supabase.from("organization_members").select("role")
    .eq("organization_id",actor.organizationId).eq("user_id",actor.userId).maybeSingle();
  if (error || !org || !["owner","admin"].includes(org.role))
    throw Error("Somente um administrador pode configurar avisos desta organização.");
  return actor;
}
const uuid = z.string().uuid();

export async function saveAvisoRuleAction(formData:FormData) {
  const actor = await authorizedEditor();
  const parsed = AvisoRuleInput.safeParse({
    id:formData.get("id") || undefined,
    name:formData.get("name"), alertCode:formData.get("alertCode"),
    cameraId:formData.get("cameraId") || "all",
    channel:formData.get("channel"),
    cooldownMinutes:formData.get("cooldownMinutes"),
    dailyLimit:formData.get("dailyLimit"),
    monthlyCreditLimit:formData.get("monthlyCreditLimit"),
  });
  if (!parsed.success) {
    throw Error("Confira o nome, o tipo de aviso e os limites definidos.");
  }
  const data = parsed.data, kind = getAvisoKind(data.alertCode);
  if (!kind) throw Error("Tipo de aviso indisponível.");
  const supabase=await createClient();
  if (data.cameraId !== "all") {
    const { data:camera,error }=await supabase.from("cameras").select("id").eq("id",data.cameraId)
      .eq("organization_id",actor.organizationId).maybeSingle();
    if(error||!camera) throw Error("Selecione uma câmera da sua organização.");
  }
  const values={
    name:data.name,alert_code:data.alertCode,source_kind:kind.source,
    camera_id:data.cameraId==="all"?null:data.cameraId,
    camera_scope:data.cameraId==="all"?"all" as const:"camera" as const,
    channel:data.channel,cooldown_minutes:data.cooldownMinutes,daily_limit:data.dailyLimit,
    monthly_credit_limit:data.monthlyCreditLimit,updated_at:new Date().toISOString(),
  };
  // Preserve 'paused' on edit. A missing selected camera must be reselected
  // explicitly; editing must NEVER silently broaden the camera scope.
  if(!data.id){
    // Atomic database operation: never expose a rule as active unless the same
    // authenticated recipient was successfully authorized in that transaction.
    const {data:created,error}=await supabase.rpc("aviso_create_and_activate_self",{
      p_org:actor.organizationId,p_name:data.name,p_code:data.alertCode,
      p_source:kind.source,p_camera:data.cameraId==="all"?null:data.cameraId,
      p_scope:data.cameraId==="all"?"all":"camera",p_channel:data.channel,
      p_cooldown:data.cooldownMinutes,p_daily:data.dailyLimit,
    });
    if(error?.message?.includes("aviso_pdv_whatsapp_not_ready"))
      throw Error("O WhatsApp para o aviso de possível diferença no caixa ainda está em homologação. Escolha notificação no aparelho.");
    if(error || !created || !["active","draft"].includes(created.status))
      throw Error("Não foi possível criar o aviso. Confira a configuração e tente novamente.");
    revalidatePath("/dashboard/avisos");
    if(created.status==="active")return "Aviso criado, autorizado e ativo. Você já pode receber novos acontecimentos.";
    if(created.needsDeviceOrPhone===true)return data.channel==="push"
      ? "Aviso criado. Para começar a receber, ative as notificações em um dos seus aparelhos e conclua a ativação em Meus avisos."
      : "Aviso criado. Confirme seu número na seção SMS e WhatsApp para concluir a ativação em Meus avisos.";
    return "Aviso salvo. A entrega está temporariamente indisponível; ele ainda não está ativo.";
  }
  // Editing existing rules retains the previous status. Any change to the
  // channel, type or camera revokes recipient opt-in per the DB audit trigger.
  const result=await supabase.from("aviso_rules").update(values).eq("id",data.id)
    .eq("organization_id",actor.organizationId).select("id").single();
  if(result.error?.message?.includes("aviso_pdv_whatsapp_not_ready"))
    throw Error("O WhatsApp para o aviso de possível diferença no caixa ainda está em homologação. Escolha notificação no aparelho.");
  if(result.error)throw Error("Não foi possível salvar o aviso. Confira seus dados e tente novamente.");
  revalidatePath("/dashboard/avisos");
  return "Alterações salvas. Confira o recebimento autorizado se alterou o aviso.";
}
export async function pauseAvisoRuleAction(formData:FormData) {
  const actor=await authorizedEditor(), id=uuid.parse(formData.get("id"));
  const action=z.enum(["pause","draft","activate","delete"]).parse(formData.get("operation"));
  const supabase=await createClient();
  if(action==="activate"){
    const {data:pilot,error:pilotError}=await supabase.rpc("aviso_pilot_customer_ready",{p_org:actor.organizationId});
    if(pilotError || pilot!==true)throw Error("Ativação indisponível. Confira sua sessão e a configuração dos Avisos.");
  }
  const result=action==="delete"
    ? await supabase.from("aviso_rules").delete().eq("id",id).eq("organization_id",actor.organizationId)
    : await supabase.from("aviso_rules").update({status:action==="pause"?"paused":action==="activate"?"active":"draft",updated_at:new Date().toISOString()})
      .eq("id",id).eq("organization_id",actor.organizationId);
  if(result.error)throw Error("Não foi possível atualizar este aviso.");
  revalidatePath("/dashboard/avisos");
}

/** Organization-wide paid-notification caps. Zero is the safe, default OFF budget. */
const LimitsSchema=z.object({
  monthlyCreditCap:z.coerce.number().int().min(0).max(10000),
  dailyPaidMessageCap:z.coerce.number().int().min(0).max(100),
});
export async function saveAvisoLimitsAction(formData:FormData) {
  const actor=await authorizedEditor();
  const parsed=LimitsSchema.safeParse({
    monthlyCreditCap:formData.get("monthlyCreditCap"),
    dailyPaidMessageCap:formData.get("dailyPaidMessageCap"),
  });
  if(!parsed.success)throw Error("Confira os limites de créditos e de mensagens.");
  const supabase=await createClient();
  const {error}=await supabase.from("aviso_organization_limits").upsert({
    organization_id:actor.organizationId,
    monthly_credit_cap:parsed.data.monthlyCreditCap,
    daily_paid_message_cap:parsed.data.dailyPaidMessageCap,
    updated_by:actor.userId,
    updated_at:new Date().toISOString(),
  },{onConflict:"organization_id"});
  if(error)throw Error("Não foi possível salvar os limites de avisos.");
  revalidatePath("/dashboard/avisos");
}

/** Safe inline action results; no raw SQL or provider errors reach the client. */
export type AvisoFormFeedback = { ok:boolean; message:string };
async function resultOf(
  action:(formData:FormData)=>Promise<string|void>, formData:FormData, success:string
):Promise<AvisoFormFeedback>{
  try{
    const feedback=await action(formData);
    return {ok:true,message:typeof feedback==="string"?feedback:success};
  }
  catch(error){
    const safe=error instanceof Error && [
      "Confira o nome, o tipo de aviso e os limites definidos.",
      "Selecione uma câmera da sua organização.",
      "Somente um administrador pode configurar avisos desta organização.",
      "A configuração de avisos ainda aguarda homologação.",
      "Não foi possível salvar o aviso. Confira seus dados e tente novamente.",
      "Não foi possível criar o aviso. Confira a configuração e tente novamente.",
      "Não foi possível atualizar este aviso.",
      "Ativação disponível somente para a empresa piloto autorizada.",
      "Não foi possível salvar os limites de avisos.",
      "Confira os limites de créditos e de mensagens.",
      "Confirme seu celular para este canal antes de autorizar o aviso.",
      "Não foi possível atualizar sua autorização para este aviso.",
      "O WhatsApp para o aviso de possível diferença no caixa ainda está em homologação. Escolha notificação no aparelho.",
    ].includes(error.message);
    return {ok:false,message:safe?(error as Error).message:"Não foi possível concluir. Atualize a página e tente novamente."};
  }
}
export async function saveAvisoRuleFeedbackAction(_prev:AvisoFormFeedback, formData:FormData){
  return resultOf(saveAvisoRuleAction,formData,"Aviso salvo como rascunho.");
}
export async function manageAvisoRuleFeedbackAction(_prev:AvisoFormFeedback, formData:FormData){
  return resultOf(pauseAvisoRuleAction,formData,"Aviso atualizado.");
}
export async function saveAvisoLimitsFeedbackAction(_prev:AvisoFormFeedback, formData:FormData){
  return resultOf(saveAvisoLimitsAction,formData,"Limites de gastos salvos.");
}

/** Consent is by the CURRENT recipient, for exactly one rule, independently of
 * phone ownership confirmation. No administrator can opt another user in. */
export async function setAvisoSelfRecipientAction(formData:FormData) {
  const actor=await requirePushActor();
  const ruleId=uuid.parse(formData.get("ruleId"));
  const enabled=z.enum(["yes","no"]).parse(formData.get("recipientChoice"))==="yes";
  const supabase=await createClient();
  const {data,error}=await supabase.rpc("aviso_set_self_rule_recipient",{
    p_rule:ruleId,p_org:actor.organizationId,p_enable:enabled,
  });
  if(error?.message?.includes("aviso_phone_channel_not_authorized"))
    throw Error("Confirme seu celular para este canal antes de autorizar o aviso.");
  if(error || data!==true)throw Error("Não foi possível atualizar sua autorização para este aviso.");
  revalidatePath("/dashboard/avisos");
}
export async function setAvisoSelfRecipientFeedbackAction(_prev:AvisoFormFeedback,formData:FormData){
  return resultOf(setAvisoSelfRecipientAction,formData,"Preferência de recebimento atualizada.");
}

/** Explicit session selection; authorization is rechecked inside the MFA-protected RPC. */
export async function selectAvisoOrganizationAction(formData:FormData) {
  const organizationId=uuid.parse(formData.get("organizationId"));
  const supabase=await createClient();
  const result=await supabase.rpc("aviso_select_organization",{p_organization:organizationId});
  if(result.error || result.data!==organizationId) throw Error("Não foi possível selecionar esta organização. Entre novamente e tente outra vez.");
  revalidatePath("/dashboard/avisos");
}
