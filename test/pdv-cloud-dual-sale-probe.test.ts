import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { choosePilotSalesForInspection } from "../src/pdv-legal/pilot-sale-inspection";

const branchId = "37766";
const LIFE = "8CFE728B0857";
const IDEAL = "FC77706E2048";
const ref = (vendaId: string, terminalId: string, branch = branchId) =>
  ({ vendaId, terminalId, branchId: branch });

test("pilot inspection samples only the two authorized terminals, without deduplicating across terminals", () => {
  const refs = [
    ref("1", LIFE), ref("2", LIFE), ref("3", LIFE),
    ref("1", IDEAL), ref("4", IDEAL), ref("9", "000000000000"),
  ];
  const result = choosePilotSalesForInspection(refs, [LIFE, IDEAL]);
  assert.deepEqual(result.counts, { [LIFE]: 3, [IDEAL]: 2 });
  assert.equal(result.selected.length, 5);
  assert.equal(result.skipped, 0);
  assert.deepEqual(result.selected.map(x => x.terminalId + ":" + x.vendaId), [
    LIFE + ":1", LIFE + ":2", LIFE + ":3", IDEAL + ":1", IDEAL + ":4",
  ]);
});

test("pilot inspection remains capped at eight details even when a page has 100 sales", () => {
  const refs = Array.from({ length: 100 }, (_, i) => ref(String(i + 1), i % 2 === 0 ? LIFE : IDEAL));
  const result = choosePilotSalesForInspection(refs, [LIFE, IDEAL]);
  assert.equal(result.selected.length, 8);
  assert.equal(result.skipped, 92);
  assert.equal(result.counts[LIFE], 50);
  assert.equal(result.counts[IDEAL], 50);
});

test("pilot inspection rejects missing, duplicate or invalid terminal scopes", () => {
  assert.throws(() => choosePilotSalesForInspection([], []), /scope_invalid/);
  assert.throws(() => choosePilotSalesForInspection([], [LIFE, LIFE]), /scope_invalid/);
  assert.throws(() => choosePilotSalesForInspection([], [LIFE, "bad"]), /scope_invalid/);
  assert.throws(() => choosePilotSalesForInspection([], [LIFE, IDEAL], 100), /scope_invalid/);
});

test("live HTTP probe is admin-only, bounded, and never authorizes automated reconciliation", async () => {
  const source = await readFile(new URL("../app/api/pdv/pilot/recent-sales/route.ts", import.meta.url), "utf8");
  assert.match(source, /getPdvPilotAdminScope\(\)/);
  assert.match(source, /scope\.organizationId !== orgId/);
  assert.match(source, /PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED/);
  assert.match(source, /PDV_LEGAL_INTEGRATION_SCOPE_VERIFIED/);
  assert.match(source, /pdv_legal_try_reserve_read_slot/);
  assert.match(source, /clockCalibrationVerified: false/);
  assert.match(source, /visualSaleMatchVerified: false/);
  assert.match(source, /salesSampleIncomplete/);
  assert.match(source, /"Cache-Control": "private, no-store"/);
  assert.doesNotMatch(source, /\.from\("pdv_legal_sale_records"\)\.(insert|upsert)/);
});
