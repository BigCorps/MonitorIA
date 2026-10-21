import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("source for customer appearances matches the structured event payload, preserves scope and retention", async () => {
  const migration = await readFile(new URL("../supabase/migrations/20261021180000_assistant_customer_appearances_accuracy.sql", import.meta.url), "utf8");
  assert.match(migration, /assistant_search_access_v3\(p_organization_id\)/);
  assert.match(migration, /e\.organization_id = p_organization_id/);
  assert.match(migration, /e\.deleted_at is null/);
  assert.match(migration, /e\.expires_at > now\(\)/);
  assert.match(migration, /e\.started_at >= p_from and e\.started_at < p_to/);
  assert.match(migration, /p_camera_id is null or e\.camera_id = p_camera_id/);
  assert.match(migration, /p_site_id is null or e\.site_id = p_site_id/);
  assert.match(migration, /p->>'role' as role/);
  assert.match(migration, /count\(\*\) from observations where role = 'customer'/);
  assert.doesNotMatch(migration, /person_instance_id|qualifiedCustomerVisits/);
  assert.match(migration, /revoke all on function public\.assistant_customer_appearances_v1/);
});
