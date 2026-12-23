import test from "node:test";
import { execFileSync } from "node:child_process";

test("Onii v3 distinguishes outside preroll from missing evidence", {timeout: 180_000}, () => {
  execFileSync("python3", ["-B", "test/onii_recovery_v3_test.py"], {stdio:"inherit",timeout:170_000});
});
