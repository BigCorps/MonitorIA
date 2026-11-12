import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("support pairing is restricted to the empty Meeting VM Site", async () => {
  const action = await readFile("app/dashboard/admin/customers/support-pairing/actions.ts", "utf8");
  const constants = await readFile("app/dashboard/admin/customers/support-pairing/constants.ts", "utf8");
  const page = await readFile("app/dashboard/admin/customers/support-pairing/page.tsx", "utf8");
  const form = await readFile("app/dashboard/admin/customers/support-pairing/pairing-form.tsx", "utf8");

  assert.match(action, /await requireInternalOperator\(\)/);
  assert.match(page, /await requireInternalOperator\(\)/);
  assert.match(constants, /EMERSON_VM_SITE_ID = "bd0ef729-cfd1-42a9-830c-c938c2c0f9a2"/);
  assert.match(constants, /MEETING_ORGANIZATION_ID = "a9916a63-3476-42c9-b2a0-082e8ef87e63"/);
  assert.match(action, /\.eq\("organization_id", MEETING_ORGANIZATION_ID\)/);
  assert.match(action, /\.neq\("status", "disabled"\)/);
  assert.match(action, /\.from\("agent_pairing_codes"\)\.insert/);
  assert.match(action, /created_by: operator\.id/);
  assert.match(action, /camera_id: null/);
  assert.match(action, /15 \* 60_000/);
  assert.doesNotMatch(action, /\.from\("cameras"\)\.update\(/);
  assert.doesNotMatch(action, /\.from\("agents"\)\.update\(/);
  assert.match(form, /useActionState\(/);
});
