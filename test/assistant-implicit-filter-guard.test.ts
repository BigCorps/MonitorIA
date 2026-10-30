import test from "node:test";
import assert from "node:assert/strict";
import { planDeterministicallyV2 } from "../src/assistant/deterministic-v2";
import { removeUnrequestedClosingFilter } from "../src/assistant/implicit-filter-guard";
const directory = {
  sites: [{ id: "11111111-1111-4111-8111-111111111111", name: "Loja", timezone: "America/Sao_Paulo" }],
  cameras: [{ id: "22222222-2222-4222-8222-222222222222", name: "Entrada", siteId: "11111111-1111-4111-8111-111111111111", sourceKind: "live_camera" as const }],
  zones: [], visualEntities: [], processes: [],
};
const original = planDeterministicallyV2({
  message: "Passou alguma criança no balcão hoje?", currentDate: "2026-10-21",
  timezone: "America/Sao_Paulo", selectedFrom: null, selectedTo: null,
  selectedCameraId: null, selectedSiteId: null, directory, history: [],
}).plan;
const hallucinated = {
  ...original,
  operations: original.operations.map(op => ({ ...op, afterConfirmedClosing: false })),
};
test("a pergunta sobre criança não herda filtro pós-fechamento inventado pela OpenAI", () => {
  const clean = removeUnrequestedClosingFilter(hallucinated, "Passou alguma criança no balcão hoje?", []);
  assert.ok(clean.operations.every(op => op.afterConfirmedClosing === null));
  assert.deepEqual(clean.operations.map(op => op.cameraId), hallucinated.operations.map(op => op.cameraId));
  assert.deepEqual(clean.operations.map(op => op.zoneId), hallucinated.operations.map(op => op.zoneId));
});
test("filtro explícito e filtro da conversa anterior permanecem aplicados", () => {
  assert.ok(removeUnrequestedClosingFilter(hallucinated,"Houve criança antes do fechamento?",[])
    .operations.every(op => op.afterConfirmedClosing === false));
  assert.ok(removeUnrequestedClosingFilter(hallucinated,"E na câmera Entrada?",[
    { role: "assistant", content: "Filtrei antes do fechamento", plan: hallucinated },
  ]).operations.every(op => op.afterConfirmedClosing === false));
});
