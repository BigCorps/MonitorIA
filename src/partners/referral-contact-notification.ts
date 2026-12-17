import "server-only";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { appConfig } from "@/src/lib/app-config";
import { referralContactEnabled } from "./partner-gate";

export async function deliverReferralContactAlert(id: string) {
  if (!referralContactEnabled()) return;
  const db = createAdminClient();
  const now = new Date().toISOString();
  const stale = new Date(Date.now()-10*60_000).toISOString();
  const eligible = "email_status.eq.pending,email_status.eq.failed,and(email_status.eq.sending,email_claimed_at.lt."+stale+")";
  const {data: row,error} = await db.from("monitoria_referral_contacts")
    .update({email_status:"sending",email_claimed_at:now,email_last_error:null}).eq("id",id).or(eligible)
    .select("id,organization_name,referrer_email,contact_email,contact_phone,created_at").maybeSingle();
  if (error || !row) return;
  const key=process.env.RESEND_API_KEY?.trim(), sender=process.env.RESEND_FROM?.trim();
  const destination=process.env.INTEGRATION_REQUEST_EMAIL?.trim() || appConfig.legal.legalEmail;
  let failure: string | null = "email_not_configured";
  if (key && sender && destination) {
    const envelope=sender.match(/<([^>]+)>$/)?.[1]?.trim() || sender;
    const body=[
      "Nova indicação de cliente para a MonitorIA.",
      "Empresa que indicou: "+row.organization_name, "E-mail de quem indicou: "+row.referrer_email,
      "E-mail da pessoa indicada: "+row.contact_email, "Telefone/WhatsApp: "+row.contact_phone,
      "Registro: "+row.id, "Data (UTC): "+row.created_at,
      "A equipe deve entrar em contato. Nenhuma comissão foi concedida por este envio.",
      "Painel: "+appConfig.url+"/dashboard/admin/indicacoes"
    ].join("\n");
    try {
      const response=await fetch("https://api.resend.com/emails",{
        method:"POST",headers:{Authorization:"Bearer "+key,"Content-Type":"application/json","Idempotency-Key":"monitoria-referral-contact/"+row.id},
        body:JSON.stringify({from:"MonitorIA <"+envelope+">",to:[destination],subject:"[MonitorIA] Nova indicação — "+String(row.organization_name).replace(/[\r\n]/g," ").slice(0,80),text:body}),
        signal:AbortSignal.timeout(9000)
      });
      failure=response.ok?null:"resend_http_"+response.status;
    } catch { failure="resend_delivery_failed"; }
  }
  const {error: updateError}=await db.from("monitoria_referral_contacts")
    .update(failure?{email_status:"failed",email_last_error:failure}:{email_status:"sent",email_sent_at:new Date().toISOString(),email_last_error:null})
    .eq("id",id).eq("email_status","sending").eq("email_claimed_at",now);
  if (updateError) console.error("[referrals] email state update failed",updateError.code);
}
export async function drainReferralContactAlerts() {
  if (!referralContactEnabled()) return;
  const stale=new Date(Date.now()-10*60_000).toISOString();
  const {data,error}=await createAdminClient().from("monitoria_referral_contacts").select("id")
    .or("email_status.eq.pending,email_status.eq.failed,and(email_status.eq.sending,email_claimed_at.lt."+stale+")")
    .order("created_at",{ascending:true}).limit(6);
  if(error) { console.error("[referrals] email scan failed",error.code); return; }
  for(const row of data??[]) await deliverReferralContactAlert(row.id).catch(()=>console.error("[referrals] delivery deferred"));
}
