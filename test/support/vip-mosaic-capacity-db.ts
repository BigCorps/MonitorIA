import { readFile } from "node:fs/promises";

export async function installMosaicCapacityFixture(db: { exec(sql: string): Promise<unknown> }) {
  await db.exec("alter table public.trial_runs add column max_cameras smallint not null default 6");
  for (const file of [
    "20261129021454_vip_mosaic_pretrial_setup.sql",
    "20261130120300_vip_mosaic_group_diagnostics.sql",
    "20261203195400_vip_mosaic_setup_transport.sql",
    "20261203202000_vip_mosaic_rc7_onboarding.sql",
    "20261203210000_vip_mosaic_remote_setup_maps.sql",
    "20261204100000_vip_mosaic_managed_capacity.sql",
  ]) {
    await db.exec(await readFile(new URL("../../supabase/migrations/" + file, import.meta.url), "utf8"));
  }
}
