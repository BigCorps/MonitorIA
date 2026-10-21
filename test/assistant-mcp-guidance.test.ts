import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { assistantMaySuggestMcp } from "../src/assistant/mcp-guidance";

test("a falta de eventos, a saúde das câmeras e os limites de cobertura não oferecem MCP por padrão", () => {
  for (const message of [
    "Quais câmeras tiveram problemas?",
    "Não encontrei eventos com crianças",
    "Nenhum pacote apareceu",
    "A câmera não respondeu enquanto estava offline",
    "Quais registros existem desde que instalei o Agent?",
    "Houve entregas na manhã de ontem?",
  ]) assert.equal(assistantMaySuggestMcp(message), false, message);
});

test("MCP aparece só depois de insatisfação explícita ou interesse em outra IA", () => {
  for (const message of [
    "Não gostei dessa resposta",
    "Essa resposta não ajudou",
    "Sua resposta está incorreta",
    "Quero conectar o MonitorIA ao ChatGPT",
    "Como integrar pelo MCP?",
    "Posso usar esses dados no Claude?",
  ]) assert.equal(assistantMaySuggestMcp(message), true, message);
});

test("o botão de insatisfação abre opção voluntária; nenhuma mensagem de dados insuficientes dispara MCP", async () => {
  const offer = await readFile(new URL("../app/dashboard/search/assistant-mcp-offer.tsx", import.meta.url), "utf8");
  const guidance = await readFile(new URL("../src/assistant/mcp-guidance.ts", import.meta.url), "utf8");
  assert.match(offer, /onClick=\{\(\) => setUnsatisfied\(true\)\}/);
  assert.match(offer, /dashboard\/profile\/mcp-connections/);
  assert.doesNotMatch(guidance, /NO_COVERAGE|totalIsExact|incidentCount/);
});
