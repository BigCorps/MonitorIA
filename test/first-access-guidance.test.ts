import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { withCredentials } from "../agent/src/discovery/onvif.js";
import { CURRENT_AGENT_VERSION, DEFAULT_INSTALLER_URLS, installerUrlFor } from "../src/lib/installer-data.js";

test("onboarding salva o local e deixa a câmera para depois da descoberta", async () => {
  const [page, actions, dashboard] = await Promise.all([
    readFile(new URL("../app/onboarding/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/onboarding/actions.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/dashboard/page.tsx", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(page, /name="camera_name"/);
  assert.doesNotMatch(page, /name="monitoring_goals"/);
  assert.doesNotMatch(actions, /pendingCameraValues/);
  assert.doesNotMatch(actions, /\.from\("cameras"\)\.insert/);
  assert.match(dashboard, /if \(firstRun && !assistedSetup && !managedOperational && firstRun\.stage < 5\)/);
  assert.match(dashboard, /FirstRunSetup/);
});

test("primeiro acesso mostra opções de instalação junto do código", async () => {
  const [guide, pairing, installerActions] = await Promise.all([
    readFile(new URL("../app/dashboard/first-run-setup.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/dashboard/cameras/pairing-result.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/components/installer-platform-actions.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(guide, /InstallerPlatformActions/);
  assert.match(guide, /SitePairingCode/);
  assert.match(installerActions, /Baixar MonitorIA 24\/7/);
  assert.match(installerActions, /Abrir na Microsoft Store/);
  assert.match(installerActions, /Baixar Linux x64/);
  assert.match(pairing, /\/api\/installer\/windows/);
});

test("download oficial usa release versionada atual", () => {
  assert.equal(CURRENT_AGENT_VERSION, "1.0.9");
  assert.equal(installerUrlFor("windows"), DEFAULT_INSTALLER_URLS.windows);
  assert.equal(installerUrlFor("windows"), "https://github.com/BigCorps/MonitorIA-Downloads/releases/download/rc-v109-339046a946a8-windows-247/MonitorIA-Setup.exe");
  assert.equal(installerUrlFor("linux-x64"), "https://github.com/BigCorps/MonitorIA-Downloads/releases/download/rc-v109-339046a946a8-linux-x64/monitoria-agent-linux-x64-1.0.9.tar.gz");
  assert.equal(installerUrlFor("linux-arm64"), "https://github.com/BigCorps/MonitorIA-Downloads/releases/download/rc-v109-339046a946a8-linux-arm64/monitoria-agent-linux-arm64-1.0.9.tar.gz");
  assert.doesNotMatch(installerUrlFor("windows"), /\/releases\/latest\/download\//);
});

test("ONVIF codifica credenciais especiais uma única vez", () => {
  const url = withCredentials("rtsp://192.168.0.140:8554/stream1", {
    username: "admin@loja",
    password: "senha@forte/2026",
  });
  assert.match(url, /admin%40loja/);
  assert.match(url, /senha%40forte%2F2026/);
  assert.doesNotMatch(url, /%25(?:40|2F)/i);
});
