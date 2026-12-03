import { createAdminClient } from "@/src/lib/supabase/admin";
import { protectAlertOrganization, protectAlertsGlobalEnabled, protectReadyChannels, sendProtectNotification } from "./alerts";

export async function runProtectAlertCycle() {
  const organization = protectAlertOrganization();
  const channels = protectReadyChannels();
  const global = protectAlertsGlobalEnabled();
  if (!organization && !global) return { status: "off", processed: 0 } as const;
  const db = createAdminClient();
  let organizations: string[] = organization ? [organization] : [];
  if (global) {
    const { data, error } = await db.rpc("protect_alert_work_organizations", { p_channels: channels });
    if (error || !Array.isArray(data)) throw new Error("protect_alert_scope_unavailable");
    organizations = data.map(row => row.organization_id);
  }
  const results = await Promise.allSettled(organizations.map(id => runOrganization(db, id, channels)));
  const processed = results.reduce((count, result) => result.status === "fulfilled" ? count + result.value : count, 0);
  if (results.some(result => result.status === "rejected")) throw new Error("protect_alert_batch_incomplete");
  return { status: channels.length ? "processed" : "health_only", processed } as const;
}

async function runOrganization(db: ReturnType<typeof createAdminClient>, organization: string, channels: ReturnType<typeof protectReadyChannels>) {
  const { error: health } = await db.rpc("protect_scan_health", { p_org: organization });
  if (health) throw new Error("protect_health_scan_unavailable");
  const now = new Date().toISOString();
  const { error: expired } = await db.from("protect_deliveries").update({ state: "skipped", settled_at: now })
    .eq("organization_id", organization).eq("state", "pending").lte("valid_until", now);
  if (expired) throw new Error("protect_alert_expiry_unavailable");
  const { error: recovered } = await db.from("protect_deliveries").update({ state: "unknown", settled_at: now })
    .eq("organization_id", organization).eq("state", "sending").lt("claimed_at", new Date(Date.now() - 90_000).toISOString());
  if (recovered) throw new Error("protect_alert_recovery_unavailable");
  if (!channels.length) return 0;

  let processed = 0;
  const deadline = Date.now() + 22_000;
  for (let attempt = 0; attempt < 8 && processed < 5 && Date.now() < deadline; attempt++) {
    const { data, error } = await db.rpc("protect_claim_notification", { p_org: organization, p_channels: channels });
    if (error) throw new Error("protect_alert_claim_unavailable");
    if (!data) break;
    if (data.skipped) continue;
    const outcome = await sendProtectNotification({ ...data, organization_id: organization }, process.env);
    const { data: settled, error: settle } = await db.rpc("protect_settle_notification", {
      p_org: organization, p_id: data.id, p_state: outcome.state, p_receipt: outcome.receipt,
    });
    if (settle || settled !== true) throw new Error("protect_alert_settlement_unavailable");
    processed++;
  }
  return processed;
}
