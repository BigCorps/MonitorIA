import "server-only";
import { headers } from "next/headers";
import { vipConfig } from "@/src/vip/config";
import { createClient } from "@/src/lib/supabase/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { historyPilotOperator, historyPilotOrganization } from "./scope";

export function historyDeploymentAllowed(origin: string | null) {
  if (process.env.MONITORIA_INFERENCE_HISTORY_ENABLED !== "1") return false;
  const configuredOrigin = process.env.MONITORIA_INFERENCE_HISTORY_ORIGIN;
  const previewHosts = [process.env.VERCEL_BRANCH_URL, process.env.VERCEL_URL]
    .filter((host): host is string => !!host && /^[a-z0-9-]+\.vercel\.app$/i.test(host));
  const allowedOrigins = configuredOrigin ? [configuredOrigin] : process.env.VERCEL_ENV === "preview"
    ? previewHosts.map((host) => `https://${host}`)
    : [`https://${vipConfig.domain}`];
  return !!origin && allowedOrigins.includes(origin) &&
    process.env.MONITORIA_INFERENCE_HISTORY_ORG_ID === historyPilotOrganization &&
    process.env.MONITORIA_INFERENCE_HISTORY_USER_ID === historyPilotOperator;
}

export async function getInferenceLabScope() {
  if (!historyDeploymentAllowed((await headers()).get("x-monitoria-origin"))) return null;
  const org = historyPilotOrganization;
  const operator = historyPilotOperator;
  const db = await createClient();
  const { data, error } = await db.auth.getClaims();
  const claims = data?.claims;
  if (error || claims?.sub !== operator || String(claims.email).toLowerCase() !== "financeiro@bigcorps.com.br") return null;

  const [settings, membership] = await Promise.all([
    db.rpc("get_current_user_auth_settings"),
    db.from("organization_members").select("role")
      .eq("user_id", operator).eq("organization_id", org).maybeSingle(),
  ]);
  if (settings.error || typeof settings.data?.effective_mfa_required !== "boolean" || (settings.data.effective_mfa_required && claims.aal !== "aal2")
    || membership.error || !["owner", "admin"].includes(membership.data?.role)) return null;

  return getPausedHistoryPilot();
}

export async function getPausedHistoryPilot() {
  const org = historyPilotOrganization;
  const operator = historyPilotOperator;
  const admin = createAdminClient();
  const [organization, cameras, vip, delegation] = await Promise.all([
    admin.from("organizations").select("id,name").eq("id", org).maybeSingle(),
    admin.from("cameras").select("id", { count: "exact", head: true }).eq("organization_id", org).neq("status", "disabled"),
    admin.from("vip_projects").select("id", { count: "exact", head: true }).eq("organization_id", org),
    admin.from("organization_members").select("role").eq("organization_id", org).eq("user_id", operator).maybeSingle(),
  ]);
  if (organization.error || !organization.data || cameras.error || cameras.count !== 0 || vip.error || !vip.count
    || delegation.error || !["owner", "admin"].includes(delegation.data?.role)) return null;
  return { id: org, name: String(organization.data.name), operatorId: operator };
}
