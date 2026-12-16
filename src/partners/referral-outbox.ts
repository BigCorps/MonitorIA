import "server-only";
import { cookies,headers } from "next/headers";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { partnerHub, getPartnerOwner } from "./monitoria-partner";
import { partnerCodePattern, referralCookiePolicy, referralHostAllowed, referralAttributionEnabled } from "./partner-gate";

import { openReferralCookie } from "./referral-cookie";

type Workspace = { name: string; slug: string; created_by: string };

/** The authenticated RPC and the outbox INSERT commit together. An unavailable
 * hub cannot cause the referral to be lost or delay the workspace creation. */
export async function insertReferralAwareWorkspace(db: SupabaseClient, workspace: Workspace, source:"direct"|"seller_invite"="direct") {
  const jar = referralAttributionEnabled() ? await cookies() : null;
  const policy=referralCookiePolicy();
  const host=jar ? (await headers()).get("host")??"" : "";
  const candidates=jar && referralHostAllowed(host) ? jar.getAll(policy.name) : [];
  const reference=candidates.length===1 ? openReferralCookie(candidates[0].value)?.reference : undefined;
  if (!reference) {
    return db.from("organizations").insert(workspace).select("id").single();
  }
  const result = await db.rpc("monitoria_create_referred_workspace", {
    p_name: workspace.name, p_slug: workspace.slug, p_reference: reference,p_source:source,
  }).single();
  if (!result.error && result.data) {
    try { jar?.set(policy.name,"",{...policy.options,maxAge:0}); } catch { /* Already persisted atomically. */ }
  }
  return result as {data:{id:string}|null;error:typeof result.error};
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
  const [queued,review,delivered,items] = await Promise.all([
    db.from("monitoria_referral_outbox").select("organization_id",{head:true,count:"exact"}).eq("state","queued").abortSignal(AbortSignal.timeout(4000)),
    db.from("monitoria_referral_outbox").select("organization_id",{head:true,count:"exact"}).eq("state","review_required").abortSignal(AbortSignal.timeout(4000)),
    db.from("monitoria_referral_outbox").select("organization_id",{head:true,count:"exact"}).eq("state","delivered").abortSignal(AbortSignal.timeout(4000)),
    db.from("monitoria_referral_outbox").select("organization_id,referral_reference,created_at,attempts,last_error,source,organizations(name)").eq("state","review_required").order("created_at").limit(100).abortSignal(AbortSignal.timeout(4000)),
  ]);
  if ([queued,review,delivered,items].some(r=>r.error)) throw new Error("partner_outbox_overview_unavailable");
  const rows=z.array(z.object({organization_id:z.string().uuid(),referral_reference:z.string(),created_at:z.string(),
    source:z.enum(["direct","seller_invite"]),attempts:z.number().int().nonnegative(),last_error:z.enum(["hub_unavailable","hub_declined","link_unverified","identity_unverified","seller_conflict"]).nullable(),
    organizations:z.object({name:z.string()}).nullable()})).max(100).parse(items.data);
  return {queued:queued.count??0,review:review.count??0,delivered:delivered.count??0,items:rows};
}
