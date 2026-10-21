import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const work = readFileSync(".github/workflows/build-agent-v105-store-direct-blob.yml", "utf8");
const tool = readFileSync("scripts/upload-store-setup-to-blob.mjs", "utf8");

test("store uses signed official runner but no artifact quota", () => {
  assert.match(work, /Compilar e assinar Setup \+ uninstaller dos dois canais Windows/);
  assert.match(work, /Validar instalação silenciosa Store e consentimento opt-in/);
  assert.match(work, /Authenti(code|code)/);
  assert.doesNotMatch(work, /actions\/upload-artifact|actions\/download-artifact/);
  assert.match(work, /store-prep-v1\.0\.5/);
  assert.doesNotMatch(work, /gh release create agent-v/);
  assert.match(work, /BLOB_READ_WRITE_TOKEN/);
  assert.match(work, /workflow_dispatch:/);
});
test("blob is immutable, separate from Windows service, and requires signed exe", () => {
  assert.match(tool, /MonitorIA-Store-Setup/);
  assert.match(tool, /allowOverwrite: false/);
  assert.match(tool, /addRandomSuffix: false/);
  assert.match(tool, /agent\/1\.0\.5\/MonitorIA-Store-Setup\.exe/);
  assert.match(tool, /BLOB_READ_WRITE_TOKEN/);
  assert.doesNotMatch(tool, /MonitorIA-Setup\.exe/);
});
