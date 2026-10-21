import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { landingFaqForCheckout, trialFacts } from "../src/lib/landing-content.js";
import { vipFaqForCheckout } from "../src/lib/vip-landing-content.js";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("checkout Pix versus cartão respeita flag, sem prometer recorrência automática", () => {
  for (const generate of [landingFaqForCheckout, vipFaqForCheckout]) {
    const pix = generate(false).find(item => item.q.includes("pagamento"))?.a ?? "";
    const card = generate(true).find(item => item.q.includes("pagamento"))?.a ?? "";
    assert.match(pix, /Pix/);
    assert.doesNotMatch(pix, /ou cartão de crédito/);
    assert.match(card, /cartão de crédito/);
    assert.match(card, /não existe cobrança automática|não é uma assinatura automática/);
  }
});

test("trial Standard oferece duas modalidades; VIP não se converte em checkout público", () => {
  const trial = trialFacts.map(item => `${item.value} ${item.label}`).join(" ");
  assert.match(trial, /24h com 1 câmera/);
  assert.match(trial, /60 min com até 6 câmeras/);
  const vip = read("src/components/vip-landing/hero.tsx");
  assert.match(vip, /Solicitar demonstração/);
  assert.match(vip, /href="#contato"/);
  assert.doesNotMatch(vip, /login\?criar=1/);
});

test("demonstração não inventa evidências de clientes", () => {
  const demonstration = read("src/components/landing/search-demonstration.tsx");
  assert.match(demonstration, /Visualização explicativa/);
  assert.match(demonstration, /depois do fechamento ontem/);
  assert.doesNotMatch(demonstration, /(?:\d{2}:\d{2}:\d{2}|\.webp|\.mp4)/);
  const standard = read("app/page.tsx");
  const vip = read("app/vip/landing/page.tsx");
  assert.ok(standard.indexOf("<SearchDemonstration") < standard.indexOf("<Problem />"));
  assert.ok(vip.indexOf("<SearchDemonstration") < vip.indexOf("<VipProblem />"));
  assert.match(vip, /index: false/);
});
