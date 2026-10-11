import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("MonitorIA landing and VIP landing use safe external support", () => {
  const code = read("src/components/support/external-support-launcher.tsx");
  const root = read("app/layout.tsx");
  assert.match(root, /<ExternalSupportLauncher \/>/);
  assert.match(code, /pathname !== "\/" && pathname !== "\/vip\/landing"/);
  assert.match(code, /rel="noopener noreferrer"/);
  assert.match(code, /https:\/\/www\.minhai\.app\/monitoria\/suporte/);
  assert.doesNotMatch(code, /localStorage|cookies\(|getUser|authorization|camera_id/);
});
test("dashboard support keeps WhatsApp and adds central chat with privacy notice", () => {
  const code = read("app/dashboard/support/page.tsx");
  assert.match(code, /appConfig.whatsappUrl/);
  assert.match(code, /Abrir chat do suporte/);
  assert.match(code, /Não compartilhamos automaticamente/);
});
