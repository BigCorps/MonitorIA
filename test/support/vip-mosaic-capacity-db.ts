import { readFile } from "node:fs/promises";

export async function installMosaicCapacityFixture(db: { exec(sql: string): Promise<unknown> }, beforeOperation?: (migration: string) => Promise<void>) {
  await db.exec("alter table public.trial_runs add column max_cameras smallint not null default 6");
  await db.exec("alter table public.camera_profiles add column if not exists environment_description text not null default ''");
  await db.exec(`
    create table public.operational_alerts(id uuid primary key default gen_random_uuid(),organization_id uuid,site_id uuid,camera_id uuid,
      agent_id uuid,alert_code text constraint operational_alerts_alert_code_check check (alert_code is not null),severity text,status text not null default 'open',dedupe_key text,title text,summary text,condition jsonb,
      first_observed_at timestamptz,last_observed_at timestamptz,last_evaluated_at timestamptz,resolved_at timestamptz,resolution_reason text);
    create unique index mosaic_fixture_active_alert on public.operational_alerts(organization_id,dedupe_key) where status in ('open','acknowledged');
    create table public.aviso_rules(alert_code text constraint aviso_rules_alert_code_check check (alert_code is not null),
      source_kind text, channel text, camera_scope text, constraint aviso_code_kind check (source_kind is not null));
    grant select,insert,update on public.operational_alerts to service_role;
  `);
  for (const file of [
    "20261129021454_vip_mosaic_pretrial_setup.sql",
    "20261130120300_vip_mosaic_group_diagnostics.sql",
    "20261203195400_vip_mosaic_setup_transport.sql",
    "20261203202000_vip_mosaic_rc7_onboarding.sql",
    "20261203210000_vip_mosaic_remote_setup_maps.sql",
    "20261204100000_vip_mosaic_managed_capacity.sql",
    "20261204110000_vip_mosaic_autonomous_operation.sql",
  ]) {
    const sql = await readFile(new URL("../../supabase/migrations/" + file, import.meta.url), "utf8");
    if (file.includes("autonomous_operation")) await beforeOperation?.(sql);
    await db.exec(sql);
  }
  for (const file of ["verify_vip_mosaic_rc7.sql", "validate_vip_mosaic_rc7_constraints.sql"]) {
    await db.exec(await readFile(new URL("../../supabase/verify/" + file,import.meta.url),"utf8"));
  }
}
