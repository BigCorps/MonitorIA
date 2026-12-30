// Invoke the candidate's existing suites through the ordinary web CI glob.
// No service endpoints, real credentials, production state or deployment.
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { test } from "node:test";

test("Rubi candidate: fiscal rollover, R2 contract, authenticated Range and scoped Agent retention", () => {
  const result = spawnSync(process.execPath, [
    "--import", "tsx", "--test",
    "test/rubi-onii-rollover.test.mts",
    "test/rubi-visit-r2-contract.test.mts",
    "test/rubi-visit-r2-playback.test.mts",
    "agent/test/rubi-receipt-hold.test.mjs",
  ], { cwd: process.cwd(), encoding: "utf8", timeout: 180_000, maxBuffer: 4 * 1024 * 1024 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, (result.stdout ?? "") + "\n" + (result.stderr ?? ""));
});
