import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { getReportedRuntimeVersion, enableV104RuntimeVersion, enableV105RuntimeVersion } from "../agent/src/v104/signer-state";

test("1.0.4 baseline and 1.0.5 pilot identities are isolated", () => {
  enableV104RuntimeVersion();
  assert.equal(getReportedRuntimeVersion(), "1.0.4");
  enableV105RuntimeVersion();
  assert.equal(getReportedRuntimeVersion(), "1.0.5");
});

test("1.0.5 uses hardened core, correct runtime version in every authenticated path", async () => {
  const files = await Promise.all([
    readFile(new URL("../agent/src/index-v105.ts", import.meta.url), "utf8"),
    readFile(new URL("../agent/src/index-v104.ts", import.meta.url), "utf8"),
    readFile(new URL("../agent/src/api.ts", import.meta.url), "utf8"),
    readFile(new URL("../agent/src/v102/api.ts", import.meta.url), "utf8"),
    readFile(new URL("../agent/src/v104/service-runtime.ts", import.meta.url), "utf8"),
  ]);
  assert.match(files[0], /installV104Runtime\(\);\s*[\s\S]*?enableV105RuntimeVersion\(\);/);
  assert.match(files[0], /Autoteste MonitorIA Agent v1\.0\.5 aprovado/);
  assert.doesNotMatch(files[1], /enableV105RuntimeVersion/);
  assert.match(files[2], /version: getReportedRuntimeVersion\(\)/);
  assert.match(files[2], /agentVersion: getReportedRuntimeVersion\(\)/);
  assert.match(files[3], /getReportedRuntimeVersion\(\) !== null/);
  assert.match(files[4], /version: getReportedRuntimeVersion\(\) \?\? "1\.0\.4"/);
});

test("1.0.5 installer stops tray before replacing its executable, 1.0.4 untouched", async () => {
  const installer = await readFile(new URL("../installer/monitoria.iss", import.meta.url), "utf8");
  assert.match(installer, /#if AppVersion == "1\.0\.5"/);
  assert.match(installer, /taskkill\.exe/);
  assert.match(installer, /'\/F \/IM monitoria-tray\.exe'/);
  assert.match(installer, /tasklist \/FI "IMAGENAME eq monitoria-tray\.exe"/);
  assert.match(installer, /O MonitorIA ainda esta aberto na area de notificacao/);
  const prepare = installer.indexOf("function PrepareToInstall");
  const stop = installer.indexOf("taskkill.exe", prepare);
  const serviceStop = installer.indexOf("'stop MonitorIAAgent'", prepare);
  assert.ok(prepare > 0 && stop > prepare && serviceStop > stop,
    "tray should be stopped before the service and before file replacement");
});
