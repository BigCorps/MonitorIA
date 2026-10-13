import test from "node:test";
import assert from "node:assert/strict";
import { planDeterministicallyV2 } from "../src/assistant/deterministic-v2";
import { sanitizeAssistantScope } from "../src/assistant/scope-v3";
import { AssistantClarificationError, resolveConversationWindow } from "../src/assistant/followup-v3";
import type { AssistantDirectoryV2, AssistantHistoryItemV2 } from "../src/assistant/v2-contracts";
const site = "11111111-1111-4111-8111-111111111111";
const camera = "22222222-2222-4222-8222-222222222222";
const other = "33333333-3333-4333-8333-333333333333";
const directory: AssistantDirectoryV2 = { sites: [{ id: site, name: "Local", timezone: "America/Sao_Paulo" }],
  cameras: [{ id: camera, name: "Entrada", siteId: site, sourceKind: "live_camera" }, { id: other, name: "Produção", siteId: site, sourceKind: "live_camera" }], zones: [], visualEntities: [], processes: [] };
const input = { currentDate: "2026-10-13", timezone: "America/Sao_Paulo", selectedFrom: null, selectedTo: null, selectedCameraId: null, selectedSiteId: null, directory };
const first = planDeterministicallyV2({ ...input, message: "Resuma o que aconteceu nos últimos 30 minutos.", history: [] });
const window = resolveConversationWindow({ message: "Resuma o que aconteceu nos últimos 30 minutos.", plan: first.plan, history: [], now: new Date("2026-10-13T14:44:28Z"), selectedPeriod: false })!;
const previous: AssistantHistoryItemV2 = { role: "assistant", content: "Resumo", plan: first.plan, window, windowExact: true, cameraIds: [camera] };

test("real summary -> detail -> named camera freezes the precise 30-minute interval", () => {
  assert.deepEqual(window, { fromIso: "2026-10-13T14:14:28.000Z", toIso: "2026-10-13T14:44:28.000Z" });
  const detail = planDeterministicallyV2({ ...input, message: "detalhe mais a sua resposta", history: [previous] });
  assert.equal(detail.understood, true);
  assert.ok(detail.plan.operations.some(op => op.kind === "period_summary"));
  assert.ok(detail.plan.operations.some(op => op.kind === "search_events"));
  sanitizeAssistantScope(detail.plan, directory, null, null);
  const history = [previous, { ...previous, plan: detail.plan }];
  const next = planDeterministicallyV2({ ...input, message: "e na câmera Entrada?", history });
  assert.ok(next.plan.operations.every(op => op.cameraId === camera));
  assert.deepEqual(resolveConversationWindow({ message: "e na câmera Entrada?", plan: next.plan, history, now: new Date("2026-10-14T10:00:00Z"), selectedPeriod: false }), window);
});
test("detail and why variants reuse filters, lexical subject, age and zone", () => {
  const structured = planDeterministicallyV2({ ...input, message: 'Mostre provável criança com "piano" hoje', history: [] }).plan;
  for (const message of ["detalhe mais", "explique melhor", "por quê?", "porquê?", "mais detalhes", "detalhe mais a sua resposta"]) {
    const plan = planDeterministicallyV2({ ...input, message, history: [{ ...previous, plan: structured }] }).plan;
    assert.deepEqual(plan.operations, structured.operations);
    assert.equal(plan.legacyPlan.query, structured.legacyPlan.query);
    sanitizeAssistantScope(plan, directory, null, null);
  }
});
test("missing or ambiguous camera context asks clarification instead of broadening", () => {
  assert.throws(() => planDeterministicallyV2({ ...input, message: "detalhe mais", history: [] }), AssistantClarificationError);
  assert.throws(() => planDeterministicallyV2({ ...input, message: "e naquela câmera?", history: [{ ...previous, cameraIds: [camera, other] }] }), AssistantClarificationError);
  assert.throws(() => planDeterministicallyV2({ ...input, message: "e naquela câmera Desconhecida?", history: [previous] }), AssistantClarificationError);
  const plan = planDeterministicallyV2({ ...input, message: "e naquela câmera?", history: [previous] }).plan;
  assert.ok(plan.operations.every(op => op.cameraId === camera));
});
test("selected filters and stale cross-tenant context fail closed", () => {
  assert.throws(() => planDeterministicallyV2({ ...input, selectedCameraId: other, message: "e na câmera Entrada?", history: [previous] }), AssistantClarificationError);
  const plan = planDeterministicallyV2({ ...input, message: "detalhe mais", history: [previous] }).plan;
  assert.throws(() => sanitizeAssistantScope({ ...plan, legacyPlan: { ...plan.legacyPlan, cameraId: "99999999-9999-4999-8999-999999999999" } }, directory, null, null), /assistant_scope_invalid/);
});
test("minute intervals can cross midnight without resetting to today", () => {
  assert.deepEqual(resolveConversationWindow({ message: "últimos 30 minutos", plan: first.plan, history: [], now: new Date("2026-10-14T03:10:00Z"), selectedPeriod: false }), { fromIso: "2026-10-14T02:40:00.000Z", toIso: "2026-10-14T03:10:00.000Z" });
});

test("failed authorization payload never becomes zero evidence or a completed answer", async () => {
  const { executeAssistantPlanV2 } = await import("../src/assistant/executor-v2");
  let calls = 0;
  await assert.rejects(() => executeAssistantPlanV2({ supabase: { rpc: async () => { calls++; return { data: { error: "permission_denied" }, error: null }; } },
    organizationId: site, plan: first.plan, fromIso: window.fromIso, toIso: window.toIso, compareFromIso: null, compareToIso: null }), /assistant_execution_unavailable/);
  assert.equal(calls, 1);
});

test("qualified camera requests cannot discard age, objects or a new period", () => {
  for (const message of ["e na câmera Entrada com crianças?", "e na câmera Entrada nos últimos 5 minutos?", "e na câmera Entrada com caixas?"]) {
    assert.throws(() => planDeterministicallyV2({ ...input, message, history: [previous] }), AssistantClarificationError);
  }
});
test("explicit minute refinement narrows the frozen interval before context reuse", () => {
  const message = "e só nos últimos 5 minutos?";
  const next = planDeterministicallyV2({ ...input, message, history: [previous] });
  assert.deepEqual(resolveConversationWindow({ message, plan: next.plan, history: [previous], now: new Date("2026-10-14T10:00:00Z"), selectedPeriod: false }), { fromIso: "2026-10-13T14:39:28.000Z", toIso: window.toIso });
  assert.throws(() => resolveConversationWindow({ message: "e só nos últimos 60 minutos?", plan: next.plan, history: [previous], now: new Date(), selectedPeriod: false }), AssistantClarificationError);
});
