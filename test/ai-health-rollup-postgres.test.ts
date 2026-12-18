import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("AI and health rollups preserve results, permissions and retention while reducing write amplification", () => {
  const output = execFileSync(process.execPath, [
    fileURLToPath(new URL("./fixtures/ai-health-rollup-homologation.mjs", import.meta.url)),
  ], { encoding: "utf8", timeout: 30_000 });
  assert.match(output, /ROLLUP_PARITY_OK/);
});
