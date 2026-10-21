import assert from "node:assert/strict";
import test from "node:test";
import { planDeterministicallyV2 } from "../src/assistant/deterministic-v2";
import { sanitizeAssistantScope } from "../src/assistant/scope-v3";

const site = "11111111-1111-4111-8111-111111111111";
const directory = {
  sites: [{ id: site, name: "Loja Centro", timezone: "America/Sao_Paulo" }],
  cameras: [
    { id: "22222222-2222-4222-8222-222222222222", name: "Entrada", siteId: site, sourceKind: "live_camera" as const },
    { id: "33333333-3333-4333-8333-333333333333", name: "Estoque", siteId: site, sourceKind: "live_camera" as const },
  ],
  zones: [],
  visualEntities: [],
  processes: [],
};
const plan = (message: string) => planDeterministicallyV2({
  message, currentDate: "2026-10-21", timezone: "America/Sao_Paulo",
  selectedFrom: null, selectedTo: null, selectedCameraId: null,
  selectedSiteId: null, directory, history: [],
});
test("suggested question and natural plurals use incident history without inventing camera filters", () => {
  for (const question of [
    "Quais câmeras tiveram problemas?",
    "Quais cameras apresentaram falhas?",
    "Quais câmeras ficaram desconectadas?",
  ]) {
    const result = plan(question);
    assert.equal(result.understood, true, question);
    assert.ok(result.plan.operations.some(op => op.kind === "camera_health_history"), question);
    const scoped = sanitizeAssistantScope(result.plan, directory, null, null);
    assert.equal(scoped.legacyPlan.cameraId, null, question);
    assert.ok(scoped.operations.every(op => !op.cameraId && !op.siteId), question);
  }
});
test("current state questions do not silently query historical incidents", () => {
  for (const question of ["Quais câmeras estão com problemas?", "Há câmeras offline?"]) {
    const result = plan(question);
    assert.equal(result.understood, true, question);
    assert.ok(result.plan.operations.some(op => op.kind === "camera_health_current"), question);
    assert.doesNotThrow(() => sanitizeAssistantScope(result.plan, directory, null, null));
  }
});

test("consulta desde a instalação do Agent inclui todo o histórico ainda retido", () => {
  for (const question of [
    "Mostre os acontecimentos desde que instalei o Agent",
    "Pesquise desde que o agente está funcionando",
    "Liste eventos de todo o período disponível",
  ]) {
    const result = plan(question);
    assert.ok(result.plan.plannerNotes.includes("period:available"), question);
  }
});
