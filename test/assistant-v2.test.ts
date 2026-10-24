import assert from "node:assert/strict";
import test from "node:test";
import { recoverEmptySearch, sanitizeRecoveryTerms, shouldRecoverEmptySearch } from "../src/assistant/zero-result-recovery";
import { requestsAllCameras, sanitizeAssistantScope } from "../src/assistant/scope-v3";
import { buildAssistantChart } from "../src/assistant/chart";
import {
  answerDeterministicallyV2,
  planDeterministicallyV2,
  ensureAfterClosingConclusion,
} from "../src/assistant/deterministic-v2";

const directory = {
  sites: [{ id: "11111111-1111-4111-8111-111111111111", name: "Loja Centro", timezone: "America/Sao_Paulo" }],
  cameras: [
    { id: "22222222-2222-4222-8222-222222222222", name: "Entrada", siteId: "11111111-1111-4111-8111-111111111111", sourceKind: "live_camera" as const },
    { id: "33333333-3333-4333-8333-333333333333", name: "Estoque", siteId: "11111111-1111-4111-8111-111111111111", sourceKind: "live_camera" as const },
  ],
  zones: [{ id: "44444444-4444-4444-8444-444444444444", name: "Área Restrita", cameraId: "33333333-3333-4333-8333-333333333333", siteId: "11111111-1111-4111-8111-111111111111", zoneType: "restricted", description: "", personRoleHint: null }],
  visualEntities: [{ id: "55555555-5555-4555-8555-555555555555", name: "Portão principal", cameraId: "22222222-2222-4222-8222-222222222222", siteId: "11111111-1111-4111-8111-111111111111", entityType: "access_barrier", aliases: ["portão da frente"], enabled: true, reliability: "high" }],
  processes: [{ id: "66666666-6666-4666-8666-666666666666", name: "Fechamento da loja", processCode: "closing", cameraId: "22222222-2222-4222-8222-222222222222", siteId: "11111111-1111-4111-8111-111111111111", description: "", sessionType: "closing_procedure", aliases: [] }],
};

function plan(message: string, history: any[] = []) {
  return planDeterministicallyV2({ message, currentDate: "2026-10-01", timezone: "America/Sao_Paulo", selectedFrom: null, selectedTo: null, selectedCameraId: null, selectedSiteId: null, directory, history });
}

test("decompõe pergunta composta em várias operações", () => {
  const result = plan("Quantos clientes vieram ontem, qual câmera teve mais movimento e teve algo depois do fechamento?");
  const kinds = result.plan.operations.map((op) => `${op.kind}:${op.aggregation}:${op.metric}`);
  assert.ok(kinds.includes("period_summary:count:customers"));
  assert.ok(kinds.includes("period_summary:rank:events"));
  assert.ok(!kinds.some((value) => value.startsWith("routine_deviation:")));
  assert.ok(result.plan.operations.some(op => op.kind === "search_events" && op.afterConfirmedClosing === true && op.query === ""));
  assert.equal(result.plan.legacyPlan.fromDate, "2026-09-30");
});

test("saúde de ontem usa histórico, não estado atual", () => {
  const result = plan("A câmera Entrada ficou offline ontem?");
  assert.ok(result.plan.operations.some((op) => op.kind === "camera_health_history"));
  assert.ok(!result.plan.operations.some((op) => op.kind === "camera_health_current"));
});

test("zona configurada vira filtro estruturado", () => {
  const result = plan("Mostre os eventos da Área Restrita hoje");
  const search = result.plan.operations.find((op) => op.kind === "search_events");
  assert.equal(search?.zoneId, "44444444-4444-4444-8444-444444444444");
  assert.equal(search?.cameraId, "33333333-3333-4333-8333-333333333333");
});

test("entidade visual resolve aliases", () => {
  const result = plan("O portão da frente ficou aberto?");
  const visual = result.plan.operations.find((op) => op.kind === "visual_state");
  assert.equal(visual?.visualEntityId, "55555555-5555-4555-8555-555555555555");
});

test("direção entre duas câmeras é preservada", () => {
  const result = plan("Houve passagem da Entrada para o Estoque hoje?");
  const journey = result.plan.operations.find((op) => op.kind === "cross_camera_sequence");
  assert.equal(journey?.fromCameraId, "22222222-2222-4222-8222-222222222222");
  assert.equal(journey?.toCameraId, "33333333-3333-4333-8333-333333333333");
});

test("pergunta de prioridade usa resumo de atenção", () => {
  const result = plan("O que merece minha atenção agora?");
  assert.ok(result.plan.operations.some((op) => op.kind === "attention_summary"));
});


test("entende período de 7 dias escrito em linguagem natural", () => {
  const result = plan("Consegue identificar movimento no período de 7 dias?");
  assert.equal(result.plan.legacyPlan.fromDate, "2026-09-25");
  assert.equal(result.plan.legacyPlan.toDate, "2026-10-01");
});

test("marca pedido de todo período disponível para resolução no backend", () => {
  const result = plan("Liste os eventos de todos os dias existentes");
  assert.ok(result.plan.plannerNotes.includes("period:available"));
});

test("criança vira filtro estruturado de faixa etária", () => {
  const result = plan("Quero ver crianças na câmera Entrada nos últimos 7 dias");
  const search = result.plan.operations.find(
    (op) => op.kind === "search_events" && op.apparentAgeGroup === "child",
  );
  assert.equal(search?.cameraId, "22222222-2222-4222-8222-222222222222");
  assert.equal(search?.apparentAgeGroup, "child");
  assert.equal(result.plan.legacyPlan.fromDate, "2026-09-25");
});


test("follow-up curto sobre crianças herda câmera e período anteriores", () => {
  const previousMessage =
    "Quero ver crianças na câmera Entrada nos últimos 7 dias";
  const previous = plan(previousMessage);

  const result = plan("Viu crianças?", [
    { role: "user", content: previousMessage },
    {
      role: "assistant",
      content: "Consulta concluída.",
      plan: previous.plan,
    },
  ]);

  const search = result.plan.operations.find(
    (op) => op.kind === "search_events" && op.apparentAgeGroup === "child",
  );

  assert.equal(
    search?.cameraId,
    "22222222-2222-4222-8222-222222222222",
  );
  assert.equal(result.plan.legacyPlan.fromDate, "2026-09-25");
  assert.equal(result.plan.legacyPlan.toDate, "2026-10-01");
});

test("adolescente isolado recebe limitação explícita sem virar criança", () => {
  const message =
    "Mostre adolescentes na câmera Entrada nos últimos 7 dias";
  const result = plan(message);

  assert.ok(
    result.plan.plannerNotes.includes(
      "adolescent:unsupported_separate_class",
    ),
  );
  assert.ok(
    !result.plan.operations.some(
      (op) => op.apparentAgeGroup === "child",
    ),
  );

  const answer = answerDeterministicallyV2({
    message,
    plan: result.plan,
    retrievedData: {
      operationResults: {},
      coverage: null,
    },
    allowedEvidenceIds: [],
  });

  assert.match(
    answer.answer,
    /não possui uma classe visual separada para adolescentes/i,
  );
  assert.match(
    answer.caution ?? "",
    /não determina idade exata/i,
  );
});

function planWithChildNamedZone(message: string) {
  return planDeterministicallyV2({
    message,
    currentDate: "2026-10-01",
    timezone: "America/Sao_Paulo",
    selectedFrom: null,
    selectedTo: null,
    selectedCameraId: null,
    selectedSiteId: null,
    directory: {
      ...directory,
      zones: [{
        ...directory.zones[0],
        id: "77777777-7777-4777-8777-777777777777",
        name: "Crianças",
        cameraId: "33333333-3333-4333-8333-333333333333",
      }],
    },
    history: [],
  });
}

test("palavra crianças não ativa automaticamente zona com o mesmo nome", () => {
  const result = planWithChildNamedZone(
    "Quero ver crianças na câmera Entrada nos últimos 7 dias",
  );
  const searches = result.plan.operations.filter((op) => op.kind === "search_events");
  assert.equal(searches.length, 1, "não adicionar consulta genérica sem filtro infantil");
  assert.equal(searches[0]?.apparentAgeGroup, "child");
  assert.equal(searches[0]?.zoneId, null);
  assert.equal(searches[0]?.cameraId, "22222222-2222-4222-8222-222222222222");
  assert.equal(result.plan.legacyPlan.fromDate, "2026-09-25");
});

test("zona chamada Crianças só é aplicada quando explicitamente solicitada", () => {
  const result = planWithChildNamedZone(
    "Mostre prováveis crianças na zona Crianças nos últimos 7 dias",
  );
  const searches = result.plan.operations.filter((op) => op.kind === "search_events");
  assert.equal(searches.length, 1);
  assert.equal(searches[0]?.apparentAgeGroup, "child");
  assert.equal(searches[0]?.zoneId, "77777777-7777-4777-8777-777777777777");
  assert.equal(searches[0]?.cameraId, "33333333-3333-4333-8333-333333333333");
});

test("pergunta sobre quantidade de crianças não mistura total não filtrado", () => {
  const result = planWithChildNamedZone(
    "Quantos eventos com crianças na câmera Entrada nos últimos 7 dias?",
  );
  assert.equal(result.plan.operations.filter((op) => op.kind === "search_events").length, 1);
  assert.equal(result.plan.operations.filter((op) => op.kind === "period_summary").length, 0);
  assert.equal(result.plan.operations[0]?.apparentAgeGroup, "child");
});

function emptyExecution(dataState = "READY") {
  return {
    retrievedData: { operationResults: { op1: { total: 0, events: [] } }, coverage: { dataState } },
    candidateEvidenceIds: [],
    coverage: { dataState },
  };
}

test("segunda consulta só é permitida em busca vazia com cobertura", () => {
  const first = plan("Mostre crianças na câmera Entrada").plan;
  assert.equal(shouldRecoverEmptySearch(first, emptyExecution()), true);
  assert.equal(shouldRecoverEmptySearch(first, emptyExecution("NO_COVERAGE")), false);
  assert.equal(shouldRecoverEmptySearch(first, emptyExecution("FEATURE_DISABLED")), false);
  const found = emptyExecution();
  (found.retrievedData.operationResults as any).op1.total = 1;
  assert.equal(shouldRecoverEmptySearch(first, found), false);
  assert.equal(shouldRecoverEmptySearch(first, { ...emptyExecution(), retrievedData: { operationResults: {} } }), false);
  assert.equal(shouldRecoverEmptySearch(plan("Quantos clientes vieram ontem?").plan, emptyExecution()), false);
});

test("termos de busca são curtos, únicos e não incluem diretivas", () => {
  assert.deepEqual(
    sanitizeRecoveryTerms([" crianças ", "crianças", "@important", "pessoa", "bebê"]),
    ["crianças", "bebê"],
  );
});

test("segunda consulta preserva câmera e datas na mesma execução", async () => {
  const original = plan("Quero ver crianças na câmera Entrada nos últimos 7 dias").plan;
  const seen: unknown[] = [];
  const eventId = "88888888-8888-4888-8888-888888888888";
  const result = await recoverEmptySearch({
    plan: original, execution: emptyExecution(), terms: ["crianças"],
    from: "2026-09-25T03:00:00Z", to: "2026-10-02T03:00:00Z",
    search: async (scope) => {
      seen.push(scope);
      return { total: 1, rows: [{ id: eventId, headline: "Criança atravessa a entrada", summary: "", tags: [] }] };
    },
  });
  assert.equal(result.kind, "textual");
  assert.deepEqual(seen, [{
    query: "crianças", from: "2026-09-25T03:00:00Z", to: "2026-10-02T03:00:00Z",
    cameraId: "22222222-2222-4222-8222-222222222222", siteId: "11111111-1111-4111-8111-111111111111",
    limit: original.legacyPlan.evidenceLimit,
  }]);
  assert.deepEqual(result.execution.candidateEvidenceIds, [eventId]);
  const op = original.operations[0];
  const recovered = (result.execution.retrievedData.operationResults as any)[op.id];
  assert.equal(recovered.recoveryMatchType, "text_only");
  const answer = answerDeterministicallyV2({
    message: "Quero ver crianças", plan: original,
    retrievedData: result.execution.retrievedData, allowedEvidenceIds: [eventId],
  });
  assert.match(answer.answer, /menção textual compatível/);
  assert.match(answer.answer, /sem confirmação de faixa etária/);
  assert.doesNotMatch(answer.answer, /com pelo menos uma classificação visual/);
});

test("não confunde texto de adulto com criança nem relaxa zona", async () => {
  const original = plan("Quero ver crianças na câmera Entrada").plan;
  const result = await recoverEmptySearch({
    plan: original, execution: emptyExecution(), terms: ["crianças"],
    from: "2026-09-25T03:00:00Z", to: "2026-10-02T03:00:00Z",
    search: async () => ({ total: 1, rows: [{ id: "88888888-8888-4888-8888-888888888888", headline: "Adulto caminha na entrada", tags: [] }] }),
  });
  assert.equal(result.kind, "none");
  assert.equal(result.execution.candidateEvidenceIds.length, 0);
  const zoned = plan("Mostre os eventos da Área Restrita hoje").plan;
  assert.equal(shouldRecoverEmptySearch(zoned, emptyExecution()), false);
});

test("busca textual genérica recupera evidências sem segundo balão", async () => {
  const withAge = plan("Quero ver crianças na câmera Entrada").plan;
  const original = { ...withAge, operations: withAge.operations.map((op) => ({ ...op, apparentAgeGroup: null })) };
  const op = original.operations[0];
  const execution = {
    ...emptyExecution(),
    retrievedData: { operationResults: { [op.id]: { total: 0, events: [] } }, coverage: { dataState: "READY" } },
  };
  const result = await recoverEmptySearch({
    plan: original, execution, terms: ["encomenda"],
    from: "2026-10-01T00:00:00Z", to: "2026-10-02T00:00:00Z",
    search: async () => ({ total: 1, rows: [{ id: "88888888-8888-4888-8888-888888888888", headline: "Pacote recebido" }] }),
  });
  assert.equal(result.kind, "lexical");
});


test("explicit lexical subjects outside embedding vocabulary retain attributes, quotes and exclusion", () => {
  for (const [message,query] of [["Encontre piano","piano"],["Mostre instrumento musical","instrumento musical"],["Mostre eventos com unicórnio","unicórnio"],["Mostre eventos com carro vermelho","carro vermelho"],["Mostre eventos sem piano","-piano"],['Mostre eventos com "piano no balcão"','"piano no balcão"']]) {
    const result=plan(message).plan;
    assert.equal(result.operations[0].kind,"search_events");
    assert.equal(result.operations[0].query,query);
  }
  assert.equal(plan("Mostre acontecimentos").plan.operations[0].query,"");
});


test("lexical subject survives extracted time, known camera and structured age; ambiguous exclusions fail closed", () => {
  const piano=plan("Encontre piano ontem").plan;
  assert.equal(piano.operations[0].query,"piano");
  assert.equal(piano.legacyPlan.fromDate,"2026-09-30");
  const child=plan("Mostre crianças com piano ontem").plan;
  assert.equal(child.operations[0].query,"piano");
  assert.equal(child.operations[0].apparentAgeGroup,"child");
  const scoped=plan("Encontre piano na câmera Entrada ontem").plan;
  assert.equal(scoped.operations[0].query,"piano");
  assert.equal(scoped.operations[0].cameraId,directory.cameras[0].id);
  assert.throws(()=>plan("Mostre eventos sem piano vermelho"),/assistant_scope_invalid/);
  assert.throws(()=>plan("Encontre "+"piano ".repeat(50)),/assistant_scope_invalid/);
  assert.equal(plan('Mostre eventos sem "piano vermelho"').plan.operations[0].query,'-"piano vermelho"');
});


test("quoted age words remain lexical and quoted subjects are not edited by structured age", () => {
  const child=plan('Mostre crianças com "piano adulto"').plan.operations[0];
  assert.equal(child.apparentAgeGroup,"child");assert.equal(child.query,'"piano adulto"');
  const text=plan('Mostre eventos com "criança na área"').plan.operations[0];
  assert.equal(text.apparentAgeGroup,null);assert.equal(text.query,'"criança na área"');
});


test("composed explicit searches preserve original quoted subjects and per-clause age", () => {
  const result=plan('Mostre crianças com "piano adulto" e depois mostre entregas').plan;
  const searches=result.operations.filter(op=>op.kind==="search_events");
  assert.ok(searches.some(op=>op.query==='"piano adulto"'&&op.apparentAgeGroup==="child"));
  assert.ok(searches.some(op=>op.subject==="Entregas"&&op.apparentAgeGroup===null));
  assert.ok(!searches.some(op=>op.query===""));
  assert.ok(!result.operations.some(op=>op.kind==="interactions"));
  const text=plan('Mostre eventos com "piano criança" e depois mostre entregas').plan.operations.filter(op=>op.kind==="search_events");
  assert.ok(text.some(op=>op.query==='"piano criança"'&&op.apparentAgeGroup===null));
  const comma=plan('Mostre eventos com "piano, adulto" e mostre eventos com violão').plan.operations.filter(op=>op.kind==="search_events");
  assert.ok(comma.some(op=>op.query==='"piano, adulto"'));assert.ok(comma.some(op=>op.query==="violão"));
});


test("words inside an exact quoted subject never create camera, age, count or delivery operations", () => {
  const result=plan('Mostre eventos com "entrega de criança na Entrada" e mostre eventos com piano').plan;
  const quoted=result.operations.find(op=>op.query==='"entrega de criança na Entrada"');
  assert.ok(quoted);assert.equal(quoted.apparentAgeGroup,null);assert.equal(quoted.cameraId,null);
  assert.ok(!result.operations.some(op=>op.subject==="Entregas"));
  const count=plan('Mostre eventos com "quantas pessoas"').plan;
  assert.ok(count.operations.every(op=>op.kind==="search_events"));
  const periods=plan('Mostre eventos com piano ontem e mostre eventos com "piano hoje"').plan;
  assert.ok(periods.operations.every(op=>op.fromDate==="2026-09-30"));
});


test("every explicit compound search executes, including alternate verbs and qualified deliveries", () => {
  const both=plan("Encontre piano e depois busque violão").plan.operations;
  assert.ok(both.some(op=>op.query==="piano"));assert.ok(both.some(op=>op.query==="violão"));
  const deliveries=plan("Mostre entregas com piano e depois mostre crianças").plan.operations;
  assert.ok(deliveries.some(op=>op.query==="entregas com piano"&&op.subject==="Entregas"));
  assert.ok(!deliveries.some(op=>op.query==="entrega OR encomenda OR pacote OR remessa"));
});


test("qualified compound attention fails closed instead of dropping its subject", () => {
  assert.throws(()=>plan("Mostre acontecimentos importantes com piano e depois busque violão"),/assistant_scope_invalid/);
});

test("responde explicitamente quando não houve movimento registrado após fechamento confirmado", () => {
  const message = "Houve movimento após o fechamento ontem?";
  const query = plan(message).plan;
  const search = query.operations.find(op => op.kind === "search_events" && op.afterConfirmedClosing === true && op.query === "");
  const hours = query.operations.find(op => op.kind === "operating_hours");
  assert.ok(search && hours);
  const answer = answerDeterministicallyV2({
    message, plan: query, allowedEvidenceIds: [],
    retrievedData: { coverage: { dataState: "VALID_DATA" }, operationResults: {
      [search.id]: { total: 0, events: [], totalIsExact: true, coverage: { dataState: "VALID_DATA" } },
      [hours.id]: { sessions: [{ closedAt: "2026-09-30T18:00:00-03:00", closingPrecision: "confirmed" }] },
      ...Object.fromEntries(query.operations.filter(op => op.kind === "routine_deviation").map(op => [op.id, { deviations: [] }])),
    } },
  });
  assert.match(answer.answer, /não identifiquei movimento registrado após o fechamento/i);
  assert.doesNotMatch(answer.answer, /não há desvio registrado/i);
  assert.match(answer.caution ?? "", /ausência de registros não comprova/i);
});

test("sem fechamento confirmado não confunde falta de registro com falta de movimento", () => {
  const message = "Houve movimento depois do fechamento?";
  const query = plan(message).plan;
  const search = query.operations.find(op => op.kind === "search_events" && op.afterConfirmedClosing === true && op.query === "");
  const hours = query.operations.find(op => op.kind === "operating_hours");
  assert.ok(search && hours);
  const answer = answerDeterministicallyV2({
    message, plan: query, allowedEvidenceIds: [],
    retrievedData: { coverage: { dataState: "VALID_DATA" }, operationResults: {
      [search.id]: { total: 0, events: [], totalIsExact: true, coverage: { dataState: "VALID_DATA" } },
      [hours.id]: { sessions: [] },
    } },
  });
  assert.match(answer.answer, /não foi possível confirmar movimento após o fechamento/i);
});

test("clique em gerar gráfico de linhas recupera período da conversa", () => {
  const previous = plan("Quantos eventos tivemos ontem?").plan;
  const next = plan("Gerar um gráfico de linhas", [
    { role: "user", content: "Quantos eventos tivemos ontem?" },
    { role: "assistant", content: "Eventos", plan: previous },
  ]);
  assert.equal(next.plan.legacyPlan.wantsChart, true);
  assert.equal(next.plan.legacyPlan.chartType, "line");
  assert.equal(next.plan.legacyPlan.fromDate, previous.legacyPlan.fromDate);
  assert.ok(next.plan.operations.some(op => op.kind === "period_summary"));
  assert.ok(next.plan.plannerNotes.includes("conversation:chart"));
});

test("narrativa VIP conserva a conclusão explícita da busca após fechamento", () => {
  const message = "Houve movimento após o fechamento ontem?";
  const query = plan(message).plan;
  const search = query.operations.find(op => op.kind === "search_events" && op.afterConfirmedClosing === true && op.query === "");
  const hours = query.operations.find(op => op.kind === "operating_hours");
  assert.ok(search && hours);
  const data = { operationResults: {
    [search.id]: { total: 0, totalIsExact: true, events: [], coverage: { dataState: "VALID_DATA" } },
    [hours.id]: { sessions: [{ closedAt: "2026-09-30T18:00:00-03:00" }] },
  } };
  const result = ensureAfterClosingConclusion({ answer: "A loja abriu às 8h e fechou às 18h.", plan: query, retrievedData: data });
  assert.match(result, /^Não identifiquei movimento registrado após o fechamento/i);
  assert.match(result, /A loja abriu às 8h/);
  assert.equal(ensureAfterClosingConclusion({ answer: result, plan: query, retrievedData: data }), result);
});


test("evidência canônica diária vence sessão legada ao confirmar fechamento", () => {
  const message = "Houve movimento após o fechamento ontem?";
  const query = plan(message).plan;
  const search = query.operations.find(op => op.kind === "search_events" && op.afterConfirmedClosing === true && op.query === "");
  const hours = query.operations.find(op => op.kind === "operating_hours");
  assert.ok(search && hours);
  const base = {
    plan: query,
    retrievedData: { operationResults: {
      [search.id]: { total: 0, totalIsExact: true, events: [], coverage: { dataState: "VALID_DATA" } },
      [hours.id]: { canonicalDailyEvidence: [{ closedAt: null }], sessions: [{ closedAt: "2026-09-30T18:00:00-03:00" }] },
    } },
  };
  const unconfirmed = ensureAfterClosingConclusion({ answer: "A loja abriu cedo.", ...base });
  assert.match(unconfirmed, /Não foi possível confirmar movimento após o fechamento/i);
  const verified = ensureAfterClosingConclusion({
    ...base, answer: "A loja abriu cedo.",
    retrievedData: { operationResults: {
      [search.id]: { total: 0, totalIsExact: true, events: [], coverage: { dataState: "VALID_DATA" } },
      [hours.id]: { canonicalDailyEvidence: [{ closedAt: "2026-09-30T18:05:00-03:00" }], sessions: [] },
    } },
  });
  assert.match(verified, /Não identifiquei movimento registrado após o fechamento/i);
});

test("consulta natural após o fechamento em qualquer câmera passa validação sem filtros incompatíveis", () => {
  const message = "Houve movimento após o fechamento ontem em qualquer câmera?";
  assert.equal(requestsAllCameras(message), true);
  assert.equal(requestsAllCameras("A câmera Entrada ficou offline?"), false);
  const result = plan(message).plan;
  const authorized = sanitizeAssistantScope(result, directory, null, null);
  assert.equal(authorized.legacyPlan.fromDate, "2026-09-30");
  assert.equal(authorized.legacyPlan.cameraId, null);
  assert.ok(authorized.operations.some(op => op.kind === "search_events"
    && op.afterConfirmedClosing === true && op.query === ""));
  assert.ok(!authorized.operations.some(op => op.kind !== "search_events"
    && op.afterConfirmedClosing !== null));
});

test("gráfico solicitado depois de pergunta sobre fechamento consulta movimento horário do período", () => {
  const previous = plan("O comércio foi aberto e fechado na hora certa?").plan;
  const result = plan("Gerar um gráfico de linhas", [
    { role: "user", content: "O comércio foi aberto e fechado na hora certa?" },
    { role: "assistant", content: "Abertura e fechamento", plan: previous },
  ]).plan;
  assert.equal(result.legacyPlan.chartType, "line");
  assert.equal(result.legacyPlan.chartMetric, "events_by_hour");
  assert.ok(result.operations.every(op => op.kind === "period_summary"));
  const summary = result.operations[0];
  assert.equal(summary.metric, "events");
  const chart = buildAssistantChart({
    plan: result.legacyPlan,
    retrievedData: { summary: { byHour: [{ hour: 9, events: 5 }, { hour: 18, events: 2 }] } },
    fromDate: "2026-09-30", toDate: "2026-09-30",
  });
  assert.equal(chart?.title, "Movimento por hora");
  assert.deepEqual(chart?.series[0].values, [5, 2]);
});

test("pedido de gráfico sem conversa anterior usa dados do intervalo em vez de exigir filtros", () => {
  const result = plan("Gerar um gráfico de linhas").plan;
  assert.equal(result.legacyPlan.intent, "period_summary");
  assert.equal(result.legacyPlan.chartMetric, "events_by_hour");
  assert.ok(result.operations.some(op => op.kind === "period_summary" && op.metric === "events"));
});

test("gráfico de ontem e hoje usa os dois dias como intervalo", () => {
  const result = plan("Gere um gráfico de linhas do movimento por hora de ontem e hoje").plan;
  assert.equal(result.legacyPlan.fromDate, "2026-09-30");
  assert.equal(result.legacyPlan.toDate, "2026-10-01");
  assert.ok(result.operations.some(op => op.kind === "period_summary" && op.metric === "events"));
  assert.equal(result.legacyPlan.chartType, "line");
});
