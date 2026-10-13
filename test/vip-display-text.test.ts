import test from "node:test";
import assert from "node:assert/strict";
import { vipDisplayText, vipGeneratedEventText } from "../app/vip/onboarding/vip-display-text";

test("VIP preserves Portuguese, proper names, symbols and unrecoverable text", () => {
  for (const text of ["Produção · Pessoa entrou", "São Paulo — operação", "AÇÃO", "Ângela", "Câmera 🎥", "Texto � incompleto", "Objeto retirado"]) {
    assert.equal(vipDisplayText(text), text);
  }
});
test("VIP repairs identifiable UTF-8 mojibake without rewriting wording", () => {
  assert.equal(vipDisplayText("ProduÃ§Ã£o"), "Produção");
  assert.equal(vipDisplayText("AtenÃ§Ã£o Ã  operaÃ§Ã£o"), "Atenção à operação");
  assert.equal(vipDisplayText("OperaÃƒÂ§ÃƒÂ£o"), "Operação");
  assert.equal(vipDisplayText("MonitorIA â€“ teste"), "MonitorIA – teste");
});

test("VIP repairs corrupted fragments alongside valid accents and Unicode", () => {
  assert.equal(vipDisplayText("Câmera 🎥 · ProduÃ§Ã£o"), "Câmera 🎥 · Produção");
  assert.equal(vipDisplayText("Atividade na bancada · atenÃ§Ã£o à operação"), "Atividade na bancada · atenção à operação");
  assert.equal(vipDisplayText("Produção · â€“ teste"), "Produção · – teste");
  assert.equal(vipDisplayText("Atividade no computador e na bancada ao fundo"), "Atividade no computador e na bancada ao fundo");
});

test("VIP restores the exact historical ca/da corruption from the same analysis", () => {
  const original = "Atividade no computador e na bancada ao fundo";
  const corrupted = "AtiviÚde no computador e na banÊda ao fundo";
  assert.equal(vipGeneratedEventText(corrupted, original, false), original);
  assert.equal(vipGeneratedEventText("Entrada de pessoa na banÊda", "Entrada de pessoa na bancada", false), "Entrada de pessoa na bancada");
});

test("VIP never guesses words or replaces a human revision or unrelated source", () => {
  const corrupted = "AtiviÚde no computador e na banÊda ao fundo";
  assert.equal(vipGeneratedEventText(corrupted, undefined, false), corrupted);
  assert.equal(vipGeneratedEventText(corrupted, "Atividade no computador e na bancada ao fundo", true), corrupted);
  assert.equal(vipGeneratedEventText(corrupted, "Pessoa retirou uma caixa", false), corrupted);
  assert.equal(vipGeneratedEventText("Descrição revisada", "Descrição original", true), "Descrição revisada");
  assert.equal(vipGeneratedEventText("saÚde", null, false), "saÚde");
});
