// Invoke the candidate's existing suites through the ordinary web CI glob.
// No service endpoints, real credentials, production state or deployment.
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { test } from "node:test";

test("Rubi candidate: fiscal rollover, R2 contract, authenticated Range, catalog, authority, panel and scoped Agent retention", () => {
  const result = spawnSync(process.execPath, [
    "--import", "tsx", "--test",
    "test/rubi-onii-rollover.test.mts",
    "test/rubi-visit-r2-contract.test.mts",
    "test/rubi-visit-r2-playback.test.mts",
    "agent/test/rubi-receipt-hold.test.mjs",
    "agent/test/rubi-closure-journal.test.mjs",
    "test/rubi-visit-catalog.test.mts",
    "test/rubi-visit-authority.test.mts",
    "test/rubi-panel-association.test.mts",
    "test/rubi-pair-pilot.test.mts",
    "test/rubi-source-conservation.test.mts",
  ], { cwd: process.cwd(), encoding: "utf8", timeout: 180_000, maxBuffer: 4 * 1024 * 1024 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, (result.stdout ?? "") + "\n" + (result.stderr ?? ""));
  const offline = spawnSync(process.execPath, ["test/rubi-panel-offline-harness.mjs"],
    { cwd: process.cwd(), encoding: "utf8", timeout: 60_000, maxBuffer: 1024 * 1024 });
  assert.ifError(offline.error);
  assert.equal(offline.status, 0, (offline.stdout ?? "") + "\n" + (offline.stderr ?? ""));
});
