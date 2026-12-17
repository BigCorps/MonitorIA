"use server";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { getPartnerOwner, partnerHub, validatePartnerApplicant } from "@/src/partners/monitoria-partner";
import { isReferralReference, partnerCodePattern, parseNegotiatedPercent, referralAttributionEnabled, referralWritesEnabled,verifiedCnpjRoot } from "@/src/partners/partner-gate";

const adminPath = "/dashboard/admin/indicacoes";
const applicationKey=z.string().transform(value=>value.split(":")).pipe(z.tuple([z.string().uuid(),z.string().uuid()]));
async function requirePartnerAdmin() {
  if (!referralWritesEnabled()) notFound();
  const owner = await getPartnerOwner();
  if (!owner) notFound();
  const hub = partnerHub();
  if (!hub) redirect(adminPath + "?erro=gravacao");
  return { owner, hub };
}
export async function linkPartnerAccount(form: FormData) {
  const { owner, hub } = await requirePartnerAdmin();
  const membership = z.string().uuid().safeParse(form.get("membership"));
  const account=applicationKey.safeParse(form.get("application"));
  if (!membership.success || !account.success) redirect(adminPath + "?erro=campos");
  let ok = false;
  try {
    const applicant = await validatePartnerApplicant(account.data[0],account.data[1]);
    if (applicant) {
      const { data, error } = await hub.rpc("monitoria_approve_partner_principal", {
        p_membership: membership.data, p_monitoria_user: applicant.monitoria_user, p_organization: applicant.organization_id, p_actor: owner.id,
      }).abortSignal(AbortSignal.timeout(4000));
      ok = !error && data === true;
    }
  } catch { /* fail closed */ }
  redirect(adminPath + (ok ? "?vinculado=1" : "?erro=vinculo"));
}
export async function saveCommissionAgreement(form: FormData) {
  const { owner, hub } = await requirePartnerAdmin();
  const rate = parseNegotiatedPercent(String(form.get("percent") ?? ""));
  const membership = z.string().uuid().safeParse(form.get("membership"));
  const date = String(form.get("startsAt") ?? "");
  const reason = z.string().trim().min(10).max(500).safeParse(form.get("reason"));
  if (rate === null || !membership.success || !reason.success || !/^\d{4}-\d{2}-\d{2}$/.test(date)) redirect(adminPath + "?erro=campos");
  let ok = false;
  try {
    const { error } = await hub.rpc("monitoria_set_partner_agreement", {
      p_membership: membership.data, p_actor: owner.id, p_basis_points: rate, p_starts_at: date, p_reason: reason.data,
    }).abortSignal(AbortSignal.timeout(4000));
    ok = !error;
  } catch { /* fail closed */ }
  redirect(adminPath + (ok ? "?salvo=1" : "?erro=gravacao"));
}
export async function declinePartnerApplication(form: FormData) {
  const { owner, hub } = await requirePartnerAdmin();
  const account=applicationKey.safeParse(form.get("application"));
  if (!account.success) redirect(adminPath + "?erro=campos");
  let ok = false;
  try {
    const { data, error } = await hub.rpc("monitoria_decline_partner_application", {
      p_monitoria_user: account.data[0], p_organization:account.data[1], p_actor: owner.id,
    }).abortSignal(AbortSignal.timeout(4000));
    ok = !error && data === true;
  } catch { /* fail closed */ }
  redirect(adminPath + (ok ? "?recusado=1" : "?erro=gravacao"));
}

/** No attribution for an unknown click until the owner records a decision.
 * A confirmed retry still has to pass the hub's normal active/self checks. */
export async function reviewReferralDelivery(form: FormData) {
  if (!referralAttributionEnabled()) notFound();
  const owner = await getPartnerOwner();
  if (!owner) notFound();
  const org = z.string().uuid().safeParse(form.get("organization"));
  const reason = z.string().trim().min(10).max(500).safeParse(form.get("reason"));
  const decision = z.enum(["retry","dismiss"]).safeParse(form.get("decision"));
  if (!org.success || !reason.success || !decision.success) redirect(adminPath+"?erro=campos");
  let ok=false;
  try {
    const db=createAdminClient();
    const {data,error}=await db.from("monitoria_referral_outbox").select("referral_reference,state")
      .eq("organization_id",org.data).eq("state","review_required").abortSignal(AbortSignal.timeout(4000)).maybeSingle();
    if (error || !data || !isReferralReference(data.referral_reference)) throw new Error("review_unavailable");
    let code:string|null=null;
    let businessRoot:string|null=null;
    if (decision.data==="retry") {
      businessRoot=verifiedCnpjRoot(String(form.get("verifiedCnpj")??""));
      if(!businessRoot || form.get("identityConfirmed")!=="yes") throw new Error("identity_not_verified");
      if (partnerCodePattern.test(data.referral_reference)) code=data.referral_reference;
      else {
        const hub=partnerHub();
        if (!hub) throw new Error("hub_unavailable");
        const link=await hub.rpc("monitoria_partner_link",{p_slug:data.referral_reference.slice(8)}).abortSignal(AbortSignal.timeout(4000));
        if (link.error || typeof link.data!=="string" || !partnerCodePattern.test(link.data)) throw new Error("link_unverified");
        code=link.data;
      }
    }
    const result=await db.rpc("monitoria_review_referral_outbox",{
      p_organization:org.data,p_actor:owner.id,p_expected_reference:data.referral_reference,p_approved_code:code,p_reason:reason.data,p_business_root:businessRoot,
    }).abortSignal(AbortSignal.timeout(4000));
    ok=!result.error && result.data===true;
  } catch { /* preserve review on error */ }
  redirect(adminPath+(ok?"?salvo=1":"?erro=conferencia"));
}

export async function verifyCustomerPartnerIdentity(form: FormData) {
  const { owner, hub } = await requirePartnerAdmin();
  const member = z.string().uuid().safeParse(form.get("membership"));
  const input = String(form.get("cnpj")??"");
  const cnpj = input.trim().toUpperCase().replace(/[.\/ -]/g,"");
  if (!member.success || !verifiedCnpjRoot(input) || form.get("identityConfirmed")!=="yes") redirect(adminPath+"?erro=campos");
  const result = await hub.rpc("monitoria_verify_customer_partner_cnpj",{
    p_membership:member.data,p_cnpj:cnpj,p_actor:owner.id
  }).abortSignal(AbortSignal.timeout(4000));
  redirect(adminPath+(!result.error&&result.data===true?"?salvo=1":"?erro=conferencia"));
}
