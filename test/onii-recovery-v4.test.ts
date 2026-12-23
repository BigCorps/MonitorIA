import test from "node:test";
import { execFileSync } from "node:child_process";

test("Onii v4 restores exact early-pinned originals without accepting partial clips", {timeout: 180_000}, () => {
  execFileSync("python3", ["-B", "test/onii_recovery_v4_test.py"], {stdio:"inherit",timeout:170_000});
});
