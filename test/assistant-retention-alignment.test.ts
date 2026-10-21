import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

test("cobertura contabiliza somente eventos retidos, igualmente ao RAG", async () => {
  const migration = await readFile(new URL("../supabase/migrations/20261021153000_assistant_coverage_retention_alignment.sql", import.meta.url), "utf8");
  const matches = [...migration.matchAll(/and e\.deleted_at is null and e\.expires_at > now\(\)/g)];
  assert.equal(matches.length, 3, "contagem, início e último evento devem respeitar retenção");
  assert.match(migration, /when not private\.is_org_member\(p_organization_id\) then jsonb_build_object\('error','not_authorized'\)/);
  assert.match(migration, /p_camera_id is null or c\.id = p_camera_id/);
  assert.match(migration, /p_site_id is null or c\.site_id = p_site_id/);
  assert.match(migration, /grant execute on function public\.assistant_coverage_summary_v2/);
});
