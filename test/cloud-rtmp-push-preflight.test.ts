import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("Cloud RTMP push preflight stays loopback-only or strict-RTMPS and private", () => {
  const result = spawnSync("python3", [
    "-m", "unittest", "discover",
    "-s", "infra/cloud-assisted",
    "-p", "test_rtmp_push_preflight.py",
  ], { encoding: "utf8", timeout: 30_000 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, (result.stderr || result.stdout).slice(-3500));
});
