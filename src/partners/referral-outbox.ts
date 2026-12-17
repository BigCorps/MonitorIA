import "server-only";
import { firstOnboardingWorkspaceId, insertFirstOnboardingWorkspace } from "@/src/lib/first-onboarding-workspace";
import { cookies,headers } from "next/headers";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { partnerHub, getPartnerOwner } from "./monitoria-partner";
import { partnerCodePattern, referralCookiePolicy, referralHostAllowed, referralAttributionEnabled, partnerCookieLifetime } from "./partner-gate";

import { openReferralCookie,referralCookieFromRequest } from "./referral-cookie";

type Workspace = { name: string; slug: string; created_by: string };

const intentSchema=z.object({intent_id:z.string().uuid(),organization_id:z.string().uuid(),owner_id:z.string().uuid(),
  referral_reference:z.string(),expires_at:z.string().datetime({offset:true}),state:z.enum(["reserved","queued","conflict"])});

/** Preserve first touch durably BEFORE ordinary authenticated workspace INSERT.
 * A queue/RPC outage cannot block signup or redemption. If even the independent
 * journal cannot be persisted, fail closed rather than silently lose an indication. */
export async function insertReferralAwareWorkspace(db: SupabaseClient, workspace: Workspace, source:"direct"|"seller_invite"="direct") {
  const jar = referralAttributionEnabled() ? await cookies() : null;
  const policy=referralCookiePolicy();
  const requestHeaders=jar ? await headers() : null;
  const signed=requestHeaders && referralHostAllowed(requestHeaders.get("host")??"") ?
    openReferralCookie(referralCookieFromRequest(requestHeaders,policy.name)) : null;
  const ordinary=()=>insertFirstOnboardingWorkspace(db,workspace);
  if(!jar || !requestHeaders || !referralHostAllowed(requestHeaders.get("host")??"")) return ordinary();
  const errorResult=(code:string)=>({data:null,error:{code,message:"referral_intent_unavailable",details:"",hint:""}});
  // Service role is used only for the private journal, never for workspace creation.
  const checked=await db.auth.getUser();
  if(checked.error || checked.data.user?.id!==workspace.created_by || !checked.data.user.email_confirmed_at) return signed ? errorResult("42501") : ordinary();
  const admin=createAdminClient();
  const getIntent=()=>admin.from("monitoria_referral_intents")
    .select("intent_id,organization_id,owner_id,referral_reference,expires_at,state")
    .eq("owner_id",workspace.created_by).neq("state","expired").abortSignal(AbortSignal.timeout(4000)).maybeSingle();
  try {
    let found=await getIntent();
    if(found.error) return signed ? errorResult(found.error.code??"referral_intent_unavailable") : ordinary();
    // Expired reservations with no created workspace must not block a later
    // fresh registration. The DB trigger independently protects committed ones.
    if(found.data?.state==="reserved" && Date.parse(found.data.expires_at)<=Date.now()){
      const prior=await db.from("organizations").select("id").eq("id",found.data.organization_id).eq("created_by",workspace.created_by).abortSignal(AbortSignal.timeout(4000)).maybeSingle();
      if(prior.error) return errorResult("referral_workspace_unavailable");
      if(!prior.data){
        const expired=await admin.from("monitoria_referral_intents").update({state:"expired"})
          .eq("intent_id",found.data.intent_id).eq("state","reserved").lte("expires_at",new Date().toISOString()).abortSignal(AbortSignal.timeout(4000));
        if(expired.error) return errorResult("referral_intent_unavailable");
        found=await getIntent();
        if(found.error) return errorResult("referral_intent_unavailable");
      }
    }
    if(!found.data){
      if(!signed) return ordinary();
      // INSERT only, no update: concurrent/second submissions cannot replace the first reference.
      const reserved=await admin.from("monitoria_referral_intents").insert({
        organization_id:firstOnboardingWorkspaceId(workspace.created_by),owner_id:workspace.created_by,referral_reference:signed.reference,
        source,expires_at:new Date((signed.issuedAt+partnerCookieLifetime)*1000).toISOString(),
      }).abortSignal(AbortSignal.timeout(4000));
      // Even if the reply was lost, resolve the reservation by its unique owner.
      found=await getIntent();
      if(found.error || !found.data) return errorResult(reserved.error?.code??found.error?.code??"referral_intent_unavailable");
    }
    const intent=intentSchema.parse(found.data);
    if(intent.owner_id!==workspace.created_by || intent.organization_id!==firstOnboardingWorkspaceId(workspace.created_by) || intent.state==="conflict") return errorResult("referral_intent_conflict");
    const existing=()=>db.from("organizations").select("id").eq("id",intent.organization_id)
      .eq("created_by",workspace.created_by).abortSignal(AbortSignal.timeout(4000)).maybeSingle();
    const current=await existing();
    if(current.error) return errorResult(current.error.code??"referral_workspace_unavailable");
    if(current.data){
      try { jar?.set(policy.name,"",{...policy.options,maxAge:0}); } catch { /* durable journal */ }
      return current;
    }
    if(intent.state!=="reserved" || Date.parse(intent.expires_at)<=Date.now()) return errorResult("referral_intent_expired");
    if(intent.referral_reference.startsWith("pending:") && signed && partnerCodePattern.test(signed.reference)){
      const upgraded=await admin.from("monitoria_referral_intents").update({referral_reference:signed.reference})
        .eq("intent_id",intent.intent_id).eq("state","reserved").eq("referral_reference",intent.referral_reference).abortSignal(AbortSignal.timeout(4000));
      if(upgraded.error) return errorResult("referral_intent_unavailable");
    }
    const result=await insertFirstOnboardingWorkspace(db,workspace);
    if(result.error){
      // The response may be lost after commit. Never create a different UUID.
      const committed=await existing();
      if(committed.data && !committed.error){
        try { jar?.set(policy.name,"",{...policy.options,maxAge:0}); } catch { /* durable journal */ }
        return committed;
      }
      return result;
    }
    if(result.data) try { jar?.set(policy.name,"",{...policy.options,maxAge:0}); } catch { /* durable journal */ }
    return result;
  } catch { return errorResult("referral_intent_unavailable"); }
}

const claimSchema = z.object({
  organization_id: z.string().uuid(), owner_id: z.string().uuid(),
  referral_reference: z.string().regex(partnerCodePattern), lease_id: z.string().uuid(),
  verified_business_root:z.string().regex(/^[0-9A-Z]{8}$/),identity_verified_by:z.string().uuid(),
});

/** Bounded, leased and replayable. Reuses an existing authorized cron.
 * No new scheduled job, and no work when the independent gate is disabled. */
export async function drainReferralOutbox(db: SupabaseClient) {
  if (!referralAttributionEnabled()) return;
  try {
    const materialized=await db.rpc("monitoria_materialize_referral_intents",{p_limit:10}).abortSignal(AbortSignal.timeout(4000));
    if(materialized.error) console.info(JSON.stringify({code:"partner_intent_materialization_unavailable"}));
    const hub = partnerHub();
    if (!hub) return;
    const { data, error } = await db.rpc("monitoria_claim_referral_outbox",{p_limit:5}).abortSignal(AbortSignal.timeout(4000));
    if (error) throw error;
    const claims = z.array(claimSchema).max(5).parse(data);
    await Promise.all(claims.map(async claim => {
      let outcome: "delivered" | "hub_declined" | "hub_unavailable" = "hub_unavailable";
      let referralId: string | null = null;
      try {
        const result = await hub.rpc("monitoria_capture_partner_referral", {
          p_code:claim.referral_reference,p_organization:claim.organization_id,p_owner:claim.owner_id,p_business_root:claim.verified_business_root,p_verified_by:claim.identity_verified_by,
        }).abortSignal(AbortSignal.timeout(4000));
        if (!result.error) {
          if (result.data === null) outcome = "hub_declined";
          else {
            referralId = z.string().uuid().parse(result.data);
            outcome = "delivered";
          }
        }
      } catch { /* Keep queued. If the hub committed, replay returns the same ID. */ }
      try {
        const { error } = await db.rpc("monitoria_finish_referral_outbox",{
          p_organization:claim.organization_id,p_lease:claim.lease_id,
          p_result:outcome,p_hub_referral:referralId,
        }).abortSignal(AbortSignal.timeout(4000));
        if (error) throw error;
      } catch { console.info(JSON.stringify({code:"partner_outbox_finish_unavailable"})); }
    }));
  } catch { console.info(JSON.stringify({code:"partner_outbox_unavailable"})); }
}

/** Owner/MFA-only operational summary; no customer details leak to partners. */
export async function getReferralOutboxOverview() {
  if (!referralAttributionEnabled() || !await getPartnerOwner()) return null;
  const db = createAdminClient();
  const [queued,review,delivered,items,reserved,conflicts] = await Promise.all([
    db.from("monitoria_referral_outbox").select("organization_id",{head:true,count:"exact"}).eq("state","queued").abortSignal(AbortSignal.timeout(4000)),
    db.from("monitoria_referral_outbox").select("organization_id",{head:true,count:"exact"}).eq("state","review_required").abortSignal(AbortSignal.timeout(4000)),
    db.from("monitoria_referral_outbox").select("organization_id",{head:true,count:"exact"}).eq("state","delivered").abortSignal(AbortSignal.timeout(4000)),
    db.from("monitoria_referral_outbox").select("organization_id,referral_reference,created_at,attempts,last_error,source,organizations(name)").eq("state","review_required").order("created_at").limit(100).abortSignal(AbortSignal.timeout(4000)),
    db.from("monitoria_referral_intents").select("organization_id",{head:true,count:"exact"}).eq("state","reserved").abortSignal(AbortSignal.timeout(4000)),
    db.from("monitoria_referral_intents").select("organization_id",{head:true,count:"exact"}).eq("state","conflict").abortSignal(AbortSignal.timeout(4000)),
  ]);
  if ([queued,review,delivered,items,reserved,conflicts].some(r=>r.error)) throw new Error("partner_outbox_overview_unavailable");
  const rows=z.array(z.object({organization_id:z.string().uuid(),referral_reference:z.string(),created_at:z.string(),
    source:z.enum(["direct","seller_invite"]),attempts:z.number().int().nonnegative(),last_error:z.enum(["hub_unavailable","hub_declined","link_unverified","identity_unverified","seller_conflict"]).nullable(),
    organizations:z.object({name:z.string()}).nullable()})).max(100).parse(items.data);
  return {queued:queued.count??0,review:review.count??0,delivered:delivered.count??0,reserved:reserved.count??0,conflicts:conflicts.count??0,items:rows};
}
