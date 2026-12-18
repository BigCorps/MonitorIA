import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("operational alert query migration preserves behavior, authorization and rollback in isolated Postgres", () => {
  const output = execFileSync(process.execPath, [
    fileURLToPath(new URL("./fixtures/operational-alert-queries-homologation.mjs", import.meta.url)),
  ], { encoding: "utf8", timeout: 30_000 });
  assert.match(output, /TOTAL 10 APROVADOS/);
});
