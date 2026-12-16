import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

type FirstSite = {organization_id:string;name:string;timezone:string};

/** A stable, namespaced UUID for the first site only. Later site creation is
 * unchanged and continues to use independent IDs (including duplicate names). */
export function firstOnboardingSiteId(organizationId:string):string {
  const hash=createHash("sha1")
    .update(Buffer.from("6ba7b8119dad11d180b400c04fd430c8","hex"))
    .update("https://monitoria.cam/onboarding/first-site/v1/"+organizationId.toLowerCase()).digest();
  // RFC 9562 UUIDv5 (URL namespace); SHA-1 here is for identity, not security.
  hash[6]=(hash[6]&0x0f)|0x50;
  hash[8]=(hash[8]&0x3f)|0x80;
  const hex=hash.subarray(0,16).toString("hex");
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
}

/** Only the first-site onboarding paths use this helper. Respect the original
 * authenticated sites RLS. A retry never updates an existing name/timezone. */
export async function ensureFirstOnboardingSite(db:SupabaseClient,site:FirstSite) {
  const existing=await db.from("sites").select("id").eq("organization_id",site.organization_id).limit(1);
  if(existing.error || existing.data?.length) return {error:existing.error};
  const id=firstOnboardingSiteId(site.organization_id);
  const result=await db.from("sites").upsert({...site,id},{onConflict:"id",ignoreDuplicates:true});
  // The first concurrent request may already have committed, or the insert
  // response may have been lost. Confirm the exact tenant/ID; never overwrite.
  const committed=await db.from("sites").select("id").eq("organization_id",site.organization_id).eq("id",id).maybeSingle();
  if(!committed.error && committed.data?.id===id) return {error:null};
  return {error:result.error??committed.error??{
    code:"first_site_not_confirmed",message:"Não foi possível confirmar o primeiro local.",details:"",hint:"",
  }};
}
