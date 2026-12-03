import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { faq, trialFacts, understands } from "../src/lib/landing-content.js";
import { vipFaq, vipUnderstands } from "../src/lib/vip-landing-content.js";
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("Pix e cartão anunciados sem assinatura automática", () => {
  for (const content of [faq, vipFaq]) {
    const answer = content.find(item => item.q.toLowerCase().includes("pagamento"))?.a ?? "";
    assert.match(answer, /Pix/);
    assert.match(answer, /cartão de crédito/);
    assert.match(answer, /sem renovação automática|não há cobrança automática/);
  }
});

test("avisos e PDV: comunicações condicionadas a habilitação e homologação", () => {
  for (const content of [understands, vipUnderstands]) {
    const copy = content.map(item => item.title + " " + item.text).join(" ");
    assert.match(copy, /Avisos inteligentes/);
    assert.match(copy, /WhatsApp/);
    assert.match(copy, /Push/);
    assert.match(copy, /PDV Legal/);
    assert.match(copy, /compatíveis/);
  }
});

test("modalidades de teste Standard e VIP assistido preservadas", () => {
  const trial = trialFacts.map(item => `${item.value} ${item.label}`).join(" ");
  assert.match(trial, /24h com 1 câmera/);
  assert.match(trial, /60 min com até 6 câmeras/);
  const page = read("app/vip/landing/page.tsx");
  assert.match(page, /index: process\.env\.VERCEL_ENV === "production"/);
  assert.match(read("app/vip/layout.tsx"), /index: false/);
  assert.match(page, /<VipAssistedClosing/);
  assert.doesNotMatch(page, /getVipPlanCatalog/);
});

test("demonstração sem evento ou cliente fictício", () => {
  const component = read("src/components/landing/search-demonstration.tsx");
  assert.match(component, /Visualização explicativa/);
  assert.match(component, /depois do fechamento ontem/);
  assert.doesNotMatch(component, /(?:\d{2}:\d{2}:\d{2}|\.webp|\.mp4)/);
});
