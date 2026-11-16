import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("trial Standard mantém instalação visível quando há apenas gravações", async () => {
  const page = await readFile(
    new URL("../app/dashboard/trial/page.tsx", import.meta.url),
    "utf8",
  );

  assert.match(page, /sourceKind === "live_camera"/);
  assert.match(page, /const showLiveInstallation =/);
  assert.match(page, /!hasReadyLiveCamera/);
  assert.match(page, /<InstallerPlatformActions compact \/>/);
  assert.match(page, /href="\/dashboard\/installer"/);
  assert.match(page, /href="\/dashboard\/installer\/pair"/);
  assert.match(page, /Gravações.*analisa vídeos enviados/s);
  assert.match(page, /camera\.sourceKind === "local_recording"/);
  assert.match(page, /GRAVAÇÃO PRONTA/);
});

test("a etapa de instalação de câmera ao vivo permanece responsiva", async () => {
  const stylesheet = await readFile(
    new URL("../app/dashboard/trial/trial.module.css", import.meta.url),
    "utf8",
  );

  assert.match(stylesheet, /\.liveInstallationCard\s*\{/);
  assert.match(stylesheet, /\.liveInstallationSteps\s*\{/);
  assert.match(stylesheet, /@media \(max-width: 760px\)/);
});

test("instalador apresenta gerador de código depois do download", async () => {
  const installer = await readFile(
    new URL("../app/dashboard/installer/page.tsx", import.meta.url),
    "utf8",
  );
  const pairing = await readFile(
    new URL("../app/dashboard/installer/pair/page.tsx", import.meta.url),
    "utf8",
  );

  assert.match(installer, /Gerar código de conexão/);
  assert.match(installer, /href="\\/dashboard\\/installer\\/pair"/);
  assert.match(installer, /O código de conexão é gerado aqui no painel/);
  assert.match(pairing, /Conecte o computador da loja/);
  assert.match(pairing, /RepairConnectionFlow/);
});
