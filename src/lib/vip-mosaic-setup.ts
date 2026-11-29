import "server-only";
import { createAdminClient } from "@/src/lib/supabase/admin";

export async function getVipMosaicSetup(organizationId: string, projectId: string) {
  const now = new Date().toISOString();
  const db = createAdminClient();
  const { data } = await db.from("vip_mosaic_pilots").select("setup_site_id,ends_at")
    .eq("organization_id", organizationId).eq("project_id", projectId)
    .eq("enabled", true).lte("starts_at", now).gt("ends_at", now).maybeSingle();
  if (!data?.setup_site_id) return null;
  const { data: site } = await db.from("sites").select("id")
    .eq("id", data.setup_site_id).eq("organization_id", organizationId).maybeSingle();
  return site ? { siteId: String(site.id), endsAt: String(data.ends_at) } : null;
}
