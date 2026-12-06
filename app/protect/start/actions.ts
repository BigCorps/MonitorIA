"use server";

import { redirect } from "next/navigation";
import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { z } from "zod";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { createClient } from "@/src/lib/supabase/server";
import { protectPreviewAuthOrigin } from "@/src/protect/installation";
import { appConfig } from "@/src/lib/app-config";
import { protectGeneralEnabled, protectProductionEnabled, protectReleaseEmailAllowed, protectReleaseOrg } from "@/src/protect/release";
import { requireProtectCommercial } from "../commercial";

const startPath = "/protect/start";
const attributionSchema = z.object({
  consent: z.enum(["granted","denied","unset"]),
  utm_source: z.string().max(160).optional(), utm_medium: z.string().max(160).optional(),
  utm_campaign: z.string().max(160).optional(), utm_content: z.string().max(160).optional(),
  utm_term: z.string().max(160).optional(), fbclid: z.string().max(512).optional(),
  fbp: z.string().max(250).optional(), fbc: z.string().max(550).optional(),
});
function readAttribution(formData: FormData) {
  try {
    const raw = formData.get("protect_attribution");
    if (typeof raw !== "string" || raw.length > 4096) return {};
    const parsed = attributionSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return {};
    return parsed.data.consent === "granted" ? parsed.data : {consent:parsed.data.consent};
  } catch { return {}; }
}

async function requireAuthorizedOrigin() {
  requireProtectCommercial();
  const configured = protectProductionEnabled() ? appConfig.url : protectPreviewAuthOrigin(startPath);
  const origin = (await headers()).get("origin");
  if (!configured || !origin || configured !== origin) redirect(startPath + "?status=unavailable");
  return configured;
}

export async function signUpForProtect(formData: FormData) {
  const origin = await requireAuthorizedOrigin();
  const credentials = z.object({ email: z.string().trim().email().max(254), password: z.string().min(8).max(128) })
    .safeParse({ email: formData.get("email"), password: formData.get("password") });
  if (!credentials.success) redirect(startPath + "?status=credentials");
  if (protectProductionEnabled() && !protectReleaseEmailAllowed(credentials.data.email)) redirect(startPath + "?status=restricted");
  const nonce = randomUUID();
  const intent = await createAdminClient().rpc("protect_reserve_signup_attribution", {
    p_email: credentials.data.email, p_nonce: nonce, p_attribution: readAttribution(formData),
  });
  if (intent.error) redirect(startPath + "?status=unavailable");
  const callback = new URL("/auth/callback", origin);
  callback.searchParams.set("next", startPath);
  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    ...credentials.data,
    options: { emailRedirectTo: callback.toString(), data: { protect_signup_nonce: nonce } },
  });
  if (error) redirect(startPath + "?status=signup");
  redirect(data.session ? startPath : startPath + "?status=confirm");
}

export async function createProtectWorkspace(formData: FormData) {
  await requireAuthorizedOrigin();
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) redirect("/login?next=%2Fprotect%2Fstart");
  if (protectProductionEnabled() && (!data.user.email_confirmed_at || !protectReleaseEmailAllowed(data.user.email))) {
    redirect(startPath + "?status=restricted");
  }
  const [memberships, settings, assurance] = await Promise.all([
    supabase.from("organization_members").select("organization_id").eq("user_id", data.user.id).limit(1),
    supabase.rpc("get_current_user_auth_settings"),
    supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
  ]);
  if (memberships.error || settings.error || assurance.error ||
      typeof settings.data?.effective_mfa_required !== "boolean" ||
      !["aal1", "aal2"].includes(assurance.data?.currentLevel ?? "")) redirect(startPath + "?status=unavailable");
  if (settings.data.effective_mfa_required && assurance.data?.currentLevel !== "aal2") {
    redirect("/auth/mfa?next=%2Fprotect%2Fstart");
  }
  if (memberships.data.length) redirect("/protect/central");
  const site = z.string().trim().min(2).max(160).safeParse(formData.get("site_name"));
  if (!site.success) redirect(startPath + "?status=site");
  try {
    const db = createAdminClient();
    const controlledRelease = protectProductionEnabled() && !protectGeneralEnabled();
    const expectedOrganization = controlledRelease ? protectReleaseOrg() : null;
    if (controlledRelease && !expectedOrganization) throw new Error("protect_workspace_unavailable");
    const result = await db.rpc("protect_begin_workspace_attributed", {
      p_actor: data.user.id, p_site_name: site.data, p_expected_org: expectedOrganization, p_attribution: readAttribution(formData),
    });
    if (result.error) throw new Error("protect_workspace_unavailable");
  } catch {
    redirect(startPath + "?status=unavailable");
  }
  redirect("/protect/central?protect_signup_completed=1");
}
