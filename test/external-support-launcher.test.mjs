import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
test("embed stays on marketing Standard/VIP and manual dashboard help", () => {
  const x=read("src/components/support/external-support-launcher.tsx");
  const layout=read("app/layout.tsx");
  assert.match(layout, /<ExternalSupportLauncher \/>/);
  assert.match(x, /pathname === "\/vip\/landing"/);
  assert.match(x, /pathname === "\/dashboard\/support"/);
  assert.match(x, /bigcorps-support-embed\.js/);
  assert.match(x, /color: isVip \? "#d4af37" : "#58e2c7"/);
  assert.match(x, /api\(\)\?\.destroy\(\)/);
  assert.doesNotMatch(x, /localStorage|document\.cookie|authorization|camera_id|window\.open/);
});
test("dashboard keeps WhatsApp without exposing camera details", () => {
  const x=read("app/dashboard/support/page.tsx");
  const css=read("app/dashboard/support/support.module.css");
  assert.match(x, /appConfig.whatsappUrl/);
  assert.match(x, /data-bigcorps-support-open="monitoria"/);
  assert.match(x, /Não compartilhamos automaticamente/);
  assert.match(css, /\.assistantHelp > button/);
  assert.doesNotMatch(x, /href="https:\/\/www\.minhai\.app\/monitoria\/suporte"/);
});
