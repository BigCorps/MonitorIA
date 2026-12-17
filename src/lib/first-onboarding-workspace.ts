import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

type Workspace = { name:string; slug:string; created_by:string };

/** The initial onboarding workspace has a single identity per authenticated
 * owner, across Standard/VIP, manual/guided and referred/ordinary submissions.
 * Never use this ID for the separately supported creation of additional companies. */
export function firstOnboardingWorkspaceId(ownerId:string):string {
  const hash=createHash("sha1")
    .update(Buffer.from("6ba7b8119dad11d180b400c04fd430c8","hex"))
    .update("https://monitoria.cam/onboarding/first-workspace/v1/"+ownerId.toLowerCase()).digest();
  hash[6]=(hash[6]&0x0f)|0x50;
  hash[8]=(hash[8]&0x3f)|0x80;
  const hex=hash.subarray(0,16).toString("hex");
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
}

/** Preserve original authenticated INSERT/RLS/bootstrap. A slug conflict can
 * retry with another slug, but never another workspace ID. Do not update the
 * original row. Confirm exact ID and owner even after a lost INSERT response. */
export async function insertFirstOnboardingWorkspace(db:SupabaseClient, workspace:Workspace) {
  const id=firstOnboardingWorkspaceId(workspace.created_by);
  const existing=()=>db.from("organizations").select("id").eq("id",id)
    .eq("created_by",workspace.created_by).maybeSingle();
  const current=await existing();
  if(current.error || current.data) return current;
  const result=await db.from("organizations").insert({...workspace,id}).select("id").single();
  if(!result.error && result.data?.id===id) return result;
  const committed=await existing();
  if(committed.data?.id===id && !committed.error) return committed;
  // A failed verification is not a slug collision: do not try another slug.
  if(committed.error) return committed;
  return result;
}
