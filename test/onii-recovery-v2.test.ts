import test from "node:test";
import { execFileSync } from "node:child_process";

test("Onii v2 recovery preserves real segment coverage and safely falls back to VFR", {timeout: 180_000}, () => {
  execFileSync("python3", ["-B", "test/onii_recovery_v2_test.py"], {stdio:"inherit",timeout:170_000});
});
