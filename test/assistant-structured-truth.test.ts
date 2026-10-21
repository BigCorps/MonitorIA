import test from "node:test";
import assert from "node:assert/strict";
import { planDeterministicallyV2, answerDeterministicallyV2 } from "../src/assistant/deterministic-v2";
import { executeAssistantPlanV2 } from "../src/assistant/executor-v2";

const site = "11111111-1111-4111-8111-111111111111";
const camera = "22222222-2222-4222-8222-222222222222";
const eventId = "33333333-3333-4333-8333-333333333333";
const directory = {
  sites: [{ id: site, name: "Loja", timezone: "America/Sao_Paulo" }],
  cameras: [{ id: camera, name: "Entrada", siteId: site, sourceKind: "live_camera" as const }],
  zones: [], visualEntities: [], processes: [],
};
const plan = (message: string) => planDeterministicallyV2({
  message, currentDate: "2026-10-21", timezone: "America/Sao_Paulo",
  selectedFrom: null, selectedTo: null, selectedCameraId: null, selectedSiteId: null,
  directory, history: [],
}).plan;
const period = { fromIso: "2026-10-21T03:00:00Z", toIso: "2026-10-22T03:00:00Z" };

test("pergunta natural sobre criança procura classificação estruturada se texto não a menciona", async () => {
  const selected = plan("Passou alguma criança no balcão hoje?");
  assert.equal(selected.operations.length, 1);
  assert.equal(selected.operations[0].kind, "search_events");
  assert.equal(selected.operations[0].apparentAgeGroup, "child");
  // Reproduce a nonempty lexical location qualifier without inventing an
  // unrestricted lookup: the fallback must keep the structured age and scope.
  const scoped = {
    ...selected,
    legacyPlan: { ...selected.legacyPlan, query: "balcao" },
    operations: selected.operations.map(op => ({ ...op, query: "balcao" })),
  };

  const invoked: Array<{ name: string; args: Record<string, unknown> }> = [];
  const supabase = { rpc(name: string, args: Record<string, unknown>) {
    invoked.push({ name, args });
    const data = name === "assistant_coverage_summary_v2" ? { dataState: "VALID_DATA" }
      : name === "assistant_hybrid_event_search_v3"
        ? { total: null, totalIsExact: false, returnedCount: 0, events: [] }
      : name === "assistant_structured_event_search_v3"
        ? { total: 1, events: [{ id: eventId, cameraName: "Entrada", startedAt: "2026-10-21T12:44:00Z", headline: "Pessoa na entrada" }] }
      : null;
    if (data === null) throw Error("Unexpected RPC " + name);
    return Promise.resolve({ data, error: null });
  } };
  const result = await executeAssistantPlanV2({
    supabase, organizationId: site, plan: scoped, ...period,
    compareFromIso: null, compareToIso: null, selectedPeriod: true, timeZone: "America/Sao_Paulo",
  });
  const payload = (result.retrievedData as any).operationResults[selected.operations[0].id];
  assert.equal(payload.ageOnlyFallback, true);
  assert.equal(payload.total, 1);
  assert.equal(invoked.some(x => x.name === "assistant_structured_event_search_v3" && x.args.p_apparent_age_group === "child"), true);
  const ageRpc = invoked.find(x => x.name === "assistant_structured_event_search_v3")!;
  assert.equal(ageRpc.args.p_from, period.fromIso);
  assert.equal(ageRpc.args.p_to, period.toIso);
  assert.equal(ageRpc.args.p_camera_id, selected.operations[0].cameraId);
  assert.equal(ageRpc.args.p_site_id, selected.operations[0].siteId);
  const response = answerDeterministicallyV2({
    message: "Passou alguma criança no balcão hoje?", plan: scoped,
    retrievedData: result.retrievedData, allowedEvidenceIds: [eventId],
  });
  assert.match(response.answer, /Encontrei 1 evento.*classificação visual de provável criança/);
  assert.match(response.answer, /não foi possível confirmar o detalhe adicional/);
  assert.doesNotMatch(response.answer, /não encontrei registros compatíveis/i);
});

test("contagem de atendimentos usa byType.customer_service, nunca amostra de 20 ou total de todas sessões", () => {
  const selected = plan("Quantos atendimentos teve hoje?");
  const op = selected.operations.find(x => x.kind === "interactions");
  assert.ok(op);
  assert.equal(op.metric, "customers");
  const response = answerDeterministicallyV2({
    message: "Quantos atendimentos teve hoje?", plan: selected,
    retrievedData: { operationResults: { [op.id]: {
      totalSessions: 108, byType: { customer_service: 75, staff_activity: 23, delivery_or_pickup: 10 },
      sessions: [{ session_type: "staff_activity", summary: "Equipe operando" }],
    } } },
    allowedEvidenceIds: [],
  });
  assert.match(response.answer, /75 atendimentos de clientes/);
  assert.doesNotMatch(response.answer, /108 sessões|1 período operacional/);
});

test("aparições de clientes não podem depender do número de vínculos únicos", () => {
  const selected = plan("Quantas aparições de clientes tivemos hoje?");
  const op = selected.operations.find(x => x.kind === "period_summary" && x.metric === "customers");
  assert.ok(op);
  const response = answerDeterministicallyV2({
    message: "Quantas aparições de clientes tivemos hoje?", plan: selected,
    retrievedData: { operationResults: { [op.id]: {
      summary: { customerAppearances: 0, totalEvents: 88 },
      calibratedActivity: { qualifiedCustomerVisits: 0 },
      customerActivity: { customerAppearances: 17, eventsWithCustomers: 12 },
    } } }, allowedEvidenceIds: [],
  });
  assert.match(response.answer, /17 aparições visuais de clientes prováveis em 12 acontecimentos/);
  assert.doesNotMatch(response.answer, /estimados 0/i);
});

test("classificação visual filtrada via RAG não vira zero por total não exato", () => {
  const selected = plan("Vi alguma criança hoje?");
  const op = selected.operations.find(x => x.kind === "search_events");
  assert.ok(op);
  const response = answerDeterministicallyV2({
    message: "Vi alguma criança hoje?", plan: selected,
    retrievedData: { operationResults: { [op.id]: {
      total: null, totalIsExact: false, returnedCount: 1,
      events: [{ id: eventId, headline: "Entrada monitorada", cameraName: "Entrada", startedAt: "2026-10-21T12:44:00Z" }],
    } } }, allowedEvidenceIds: [eventId],
  });
  assert.match(response.answer, /Encontrei 1 registro.*classificação visual de provável criança/);
  assert.match(response.answer, /não representam uma contagem total/);
  assert.doesNotMatch(response.answer, /não encontrei registros compatíveis/i);
});
