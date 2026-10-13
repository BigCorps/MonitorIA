import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const sql = readFileSync("supabase/migrations/20261013195000_standard_self_service_multicamera.sql", "utf8");
const action = readFileSync("app/dashboard/commercial-choice/actions.ts", "utf8");

test("Standard uses the validated multicamera engine without creating a VIP project", () => {
  assert.match(sql, /choose_standard_multicamera_trial_v1/);
  assert.match(sql, /trial_mode = 'sales_assisted'/);
  assert.match(sql, /standardTrial.*multicamera_60m/);
  assert.match(sql, /capture_started_at is not null/);
  assert.match(sql, /vip_trial_managed_separately/);
});
test("the new trial remains protected by owner auth, verified email, and one-trial checks", () => {
  assert.match(sql, /revoke all on function/);
  assert.match(sql, /to authenticated;/);
  assert.match(sql, /private.monitoria_billing_manager/);
  assert.match(sql, /private.assert_sales_trial_organization_eligibility/);
  assert.match(action, /requireAuthenticatedUser/);
});
