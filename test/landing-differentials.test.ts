import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { standardAdvantages } from "../src/lib/landing-advantages.js";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("landing Standard: oito diferenciais e integrações descritas com responsabilidade", () => {
  assert.equal(standardAdvantages.length, 8);
  assert.equal(new Set(standardAdvantages.map(item => item.icon)).size, 8);
  const first = standardAdvantages[0];
  assert.match(first.title, /câmeras conectadas ao ChatGPT, Claude e outros assistentes/);
  assert.match(first.description, /Pergunte o que aconteceu e receba os detalhes/);
  assert.match(first.description, /habilitada e autorizada/);
  const all = standardAdvantages.map(item => item.title + " " + item.description).join(" ");
  for (const keyword of ["Evidências", "Avisos", "WhatsApp", "câmeras compatíveis", "PDV", "homologadas", "painel", "histórico", "Gráficos"]) {
    assert.ok(all.includes(keyword), `Faltou diferencial: ${keyword}`);
  }
});

test("cards aparecem após o hero, antes da demonstração, sem alterar VIP", () => {
  const standard = read("app/page.tsx");
  const hero = standard.indexOf("<Hero />");
  const advantages = standard.indexOf("<StandardAdvantages />");
  const demonstration = standard.indexOf('<SearchDemonstration experience="standard"');
  assert.ok(hero >= 0 && hero < advantages && advantages < demonstration);
  assert.match(standard, /from "@\/src\/components\/landing\/advantages"/);
  const vip = read("app/vip/landing/page.tsx");
  assert.doesNotMatch(vip, /StandardAdvantages/);
});

test("grade Standard tem duas colunas no desktop e uma no mobile", () => {
  const css = read("src/components/landing/advantages.module.css");
  assert.match(css, /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /@media\s*\(max-width:\s*740px\)[\s\S]*?\.grid\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  const section = read("src/components/landing/advantages.tsx");
  assert.match(section, /aria-labelledby="standard-advantages-title"/);
  assert.match(section, /aria-hidden="true"/);
});
