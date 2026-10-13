import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
const read = (p: string) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
test("embed is available across Standard onboarding and VIP help", () => {
  const x=read("src/components/support/external-support-launcher.tsx");
  const contract=read("src/components/support/support-embed.ts");
  const layout=read("app/layout.tsx");
  assert.match(layout, /<ExternalSupportLauncher \/>/);
  assert.match(contract, /pathname === "\/vip\/landing"/);
  assert.match(contract, /pathname === "\/dashboard\/support"/);
  assert.match(contract, /bigcorps-support-embed\.js/);
  assert.match(contract, /variant: vip \? "vip" : "standard"/);
  assert.match(x, /sessionRef\.current\?\.dispose\(\)/);
  assert.doesNotMatch(x, /localStorage|document\.cookie|authorization|camera_id|window\.open/);
});
test("dashboard keeps WhatsApp without exposing camera details", () => {
  const x=read("app/dashboard/support/page.tsx");
  const css=read("app/dashboard/support/support.module.css");
  assert.match(x, /appConfig.whatsappUrl/);
  assert.match(x, /data-monitoria-support-open="monitoria"/);
  assert.match(x, /Não compartilhamos automaticamente/);
  assert.match(css, /\.assistantHelp > button/);
  assert.doesNotMatch(x, /href="https:\/\/www\.minhai\.app\/monitoria\/suporte"/);
});
