import "server-only";
import { createAdminClient } from "./supabase/admin";

export async function getVipMosaicSetup(organizationId: string, projectId: string, allowInactive = false) {
  const now = new Date().toISOString();
  const db = createAdminClient();
  const [pilot, policy] = await Promise.all([
    db.from("vip_mosaic_pilots").select("setup_site_id,starts_at,ends_at")
      .eq("organization_id", organizationId).eq("project_id", projectId).eq("enabled", true).maybeSingle(),
    db.from("vip_mosaic_managed_policies").select("agent_id,window_end,state")
      .eq("organization_id", organizationId).eq("project_id", projectId).maybeSingle(),
  ]);
  if (pilot.error || policy.error || !pilot.data?.setup_site_id) return null;
  const managed = policy.data;
  const endsAt = String(managed?.window_end ?? pilot.data.ends_at);
  const provisioning = Date.parse(endsAt) > Date.parse(now) && (managed ? managed.state !== "ended" && !managed.agent_id :
    Date.parse(pilot.data.starts_at) <= Date.parse(now));
  if (!provisioning && (!allowInactive || !managed)) return null;
  const { data: site } = await db.from("sites").select("id")
    .eq("id", pilot.data.setup_site_id).eq("organization_id", organizationId).maybeSingle();
  return site ? { siteId: String(site.id), endsAt, managed: !!managed } : null;
}
