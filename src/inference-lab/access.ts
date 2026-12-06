import "server-only";
import { headers } from "next/headers";
import { vipConfig } from "@/src/vip/config";
import { createClient } from "@/src/lib/supabase/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { historyPilotOperator, historyPilotOrganization } from "./scope";

export async function getInferenceLabScope() {
  if (process.env.MONITORIA_INFERENCE_HISTORY_ENABLED !== "1") return null;
  const configuredOrigin = process.env.MONITORIA_INFERENCE_HISTORY_ORIGIN;
  const previewHosts = [process.env.VERCEL_BRANCH_URL, process.env.VERCEL_URL]
    .filter((host): host is string => !!host && /^[a-z0-9-]+\.vercel\.app$/i.test(host));
  const allowedOrigins = configuredOrigin ? [configuredOrigin] : process.env.VERCEL_ENV === "preview"
    ? previewHosts.map((host) => `https://${host}`)
    : [`https://${vipConfig.domain}`];
  const origin = (await headers()).get("x-monitoria-origin");
  if (!origin || !allowedOrigins.includes(origin)) return null;
  const org = process.env.MONITORIA_INFERENCE_HISTORY_ORG_ID;
  const operator = process.env.MONITORIA_INFERENCE_HISTORY_USER_ID;
  if (org !== historyPilotOrganization || operator !== historyPilotOperator) return null;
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

  const admin = createAdminClient();
  const [organization, cameras, vip] = await Promise.all([
    admin.from("organizations").select("id,name").eq("id", org).maybeSingle(),
    admin.from("cameras").select("id", { count: "exact", head: true }).eq("organization_id", org).neq("status", "disabled"),
    admin.from("vip_projects").select("id", { count: "exact", head: true }).eq("organization_id", org),
  ]);
  if (organization.error || !organization.data || cameras.error || cameras.count !== 0 || vip.error || !vip.count) return null;
  return { id: org, name: String(organization.data.name), operatorId: operator };
}
