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

test("first-paint support launcher visually matches the official minhAi floating trigger", () => {
  const component = read("src/components/support/external-support-launcher.tsx");
  const css = read("src/components/support/external-support-launcher.module.css");
  // Canonical SVG from BigCorps/minhAi/public/bigcorps-support-embed.js.
  const officialPath = "M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z";
  assert.match(component, /<svg aria-hidden="true" viewBox="0 0 24 24" width="25" height="25"/);
  assert.ok(component.includes(`<path d="${officialPath}" />`));
  for (const rule of [
    "z-index: 2147483000;",
    "bottom: max(16px, env(safe-area-inset-bottom));",
    "right: max(16px, env(safe-area-inset-right));",
    "width: 56px;",
    "height: 56px;",
    "box-shadow: 0 10px 26px #0004;",
    ".standard { background: #58e2c7; color: #061916; }",
  ]) assert.ok(css.includes(rule), rule);
  assert.match(component, /!state.mounted/);
  assert.match(component, /data-monitoria-support-open="monitoria"/);
  assert.doesNotMatch(component, /loadSupportEmbed\(\)/);
});
