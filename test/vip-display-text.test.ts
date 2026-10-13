import test from "node:test";
import assert from "node:assert/strict";
import { vipDisplayText } from "../app/vip/onboarding/vip-display-text";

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
