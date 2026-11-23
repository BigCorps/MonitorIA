import assert from "node:assert/strict";
import test from "node:test";
import { AnalyzedEventSchema } from "../src/contracts/analyzed-event.js";
import { EmptySceneComplexity } from "../src/contracts/scene-intelligence.js";
import {
  guardViaNorteUnverifiedCounterMovement,
  isViaNorteUnverifiedCounterClaim,
} from "../src/lib/event-analysis.js";

const viaNorte = {
  organizationId: "85cae213-d3eb-4e91-abea-b6db7be4f866",
  cameraId: "9237b444-7901-47ba-bbce-05b519cec44f",
};

function observation(description: string) {
  return {
    type: "object_removed" as const,
    description,
    offsetSeconds: 0,
    confidence: 0.85,
    zoneIds: [],
  };
}

function counterEvent(overrides: Record<string, unknown> = {}) {
  return AnalyzedEventSchema.parse({
    schemaVersion: "1.5",
    headline: "Itens amarelos movidos/retirados na bancada do balcão",
    primaryEventType: "object_removed",
    summary: "Sequência de movimento na bancada; pacotes amarelos parecem ter sido retirados.",
    observations: [observation("Pacotes amarelos parecem ter sido manuseados na bancada.")],
    people: [],
    vehicles: [],
    objects: [{
      label: "embalagens amarelas",
      state: "present",
      color: "yellow",
      localTrackId: "o1",
      confidence: 0.8,
      zoneIds: [],
    }],
    stateObservations: [],
    sessionSignals: [],
    entityRelations: [],
    sceneComplexity: { ...EmptySceneComplexity },
    zoneIds: [],
    tags: [],
    confidence: 0.88,
    requiresReview: true,
    reviewReasons: ["possível ocultação de itens durante o movimento"],
    ...overrides,
  });
}

test("Via Norte: pacotes amarelos supostamente movidos não geram evento", () => {
  const result = guardViaNorteUnverifiedCounterMovement(counterEvent(), viaNorte);
  assert.equal(result.primaryEventType, "no_relevant_change");
  assert.deepEqual(result.observations, []);
  assert.equal(result.requiresReview, false);
  assert.ok(result.tags.includes("via_norte_routine_counter_filtered"));
});

test("Via Norte: 16h47, título possível ocultação/consumo contradiz as observações", () => {
  const event = counterEvent({
    headline: "Possível ocultação/consumo próximo ao balcão",
    summary: "Balcão com pacotes amarelos; pessoa próxima manuseia itens, possivelmente removendo-os. Sem evidência clara de abertura de embalagem ou consumo visível.",
    observations: [observation("Pacotes amarelos de produtos na bancada parecem ter sido manuseados/retirados da posição")],
    requiresReview: true,
  });
  assert.equal(guardViaNorteUnverifiedCounterMovement(event, viaNorte).primaryEventType, "no_relevant_change");
});

test("Via Norte: histórico com título especulativo não contamina novas análises", () => {
  assert.equal(isViaNorteUnverifiedCounterClaim({
    ...viaNorte,
    primaryEventType: "object_removed",
    headline: "Possível ocultação/consumo próximo ao balcão",
    summary: "Pessoa possivelmente removendo itens do balcão, sem evidência clara de consumo.",
  }), true);
});

test("Via Norte: produtos estáticos descritos como aparecidos não geram acontecimento", () => {
  const event = counterEvent({
    primaryEventType: "object_appeared",
    headline: "Atendimento no balcão com itens expostos",
    summary: "Pacotes amarelos expostos sobre o balcão; pessoa próxima ao atendimento.",
    observations: [observation("Pacotes amarelos expostos na bancada do balcão.")],
  });
  assert.equal(guardViaNorteUnverifiedCounterMovement(event, viaNorte).primaryEventType, "no_relevant_change");
});

test("Via Norte: mera proximidade e manuseio rotineiro não geram evento", () => {
  const event = counterEvent({
    primaryEventType: "person_present",
    headline: "Interação de cliente perto de bolsas e mercadorias",
    observations: [observation("Cliente próximo a bolsa pessoal e pacotes amarelos, sem consumo.")],
  });
  assert.equal(guardViaNorteUnverifiedCounterMovement(event, viaNorte).primaryEventType, "no_relevant_change");
});

test("Via Norte: alerta de atividade incomum sem ato concreto também é filtrado", () => {
  const event = counterEvent({
    primaryEventType: "unusual_activity",
    headline: "Possível ocultação/consumo na bancada",
  });
  assert.equal(guardViaNorteUnverifiedCounterMovement(event, viaNorte).primaryEventType, "no_relevant_change");
});

test("Via Norte: abertura de embalagem vista na observação permanece", () => {
  const event = counterEvent({
    headline: "Embalagem aberta por cliente",
    observations: [observation("Pessoa abre uma embalagem de produto no balcão.")],
  });
  assert.equal(guardViaNorteUnverifiedCounterMovement(event, viaNorte).primaryEventType, "object_removed");
});

test("Via Norte: consumo de refrigerante visto na observação permanece", () => {
  const event = counterEvent({
    primaryEventType: "object_appeared",
    headline: "Cliente tomando refrigerante",
    observations: [observation("Pessoa tomando refrigerante dentro da loja.")],
  });
  assert.equal(guardViaNorteUnverifiedCounterMovement(event, viaNorte).primaryEventType, "object_appeared");
});

test("Via Norte: produto colocado dentro da bolsa permanece para revisão", () => {
  const event = counterEvent({
    headline: "Possível ocultação de mercadoria",
    summary: "Pessoa coloca produto em bolsa pessoal.",
    observations: [observation("Pessoa colocou produto dentro da bolsa pessoal.")],
  });
  const result = guardViaNorteUnverifiedCounterMovement(event, viaNorte);
  assert.equal(result.primaryEventType, "object_removed");
  assert.equal(result.requiresReview, true);
});

test("Via Norte: produto escondido sob a roupa permanece", () => {
  const event = counterEvent({
    primaryEventType: "object_moved",
    observations: [observation("Pessoa esconde produto sob a roupa.")],
  });
  assert.equal(guardViaNorteUnverifiedCounterMovement(event, viaNorte).primaryEventType, "object_moved");
});

test("Via Norte: título alarmista sem observação de produto ocultado não basta", () => {
  const event = counterEvent({
    headline: "Pessoa esconde produto na bolsa",
    summary: "Pessoa esconde produto na bolsa",
    observations: [observation("Pessoa perto de pacotes e de bolsa, sem alteração visível.")],
  });
  assert.equal(guardViaNorteUnverifiedCounterMovement(event, viaNorte).primaryEventType, "no_relevant_change");
});

test("Via Norte: afirmação negada em observação não se torna prova", () => {
  const event = counterEvent({
    observations: [observation("Sem evidência de consumo do produto ou abertura da embalagem.")],
  });
  assert.equal(guardViaNorteUnverifiedCounterMovement(event, viaNorte).primaryEventType, "no_relevant_change");
});

test("Via Norte: histórico real de consumo explícito não é filtrado", () => {
  assert.equal(isViaNorteUnverifiedCounterClaim({
    ...viaNorte,
    primaryEventType: "object_removed",
    headline: "Bebida consumida",
    summary: "Pessoa bebendo refrigerante na loja.",
  }), false);
});

test("Demais câmeras e organizações não são afetadas", () => {
  const event = counterEvent();
  assert.equal(guardViaNorteUnverifiedCounterMovement(event, {
    ...viaNorte, cameraId: "4b95f1b5-56e1-4ea2-a613-69e8b7bb9b71",
  }).primaryEventType, event.primaryEventType);
  assert.equal(guardViaNorteUnverifiedCounterMovement(event, {
    ...viaNorte, organizationId: "4b95f1b5-56e1-4ea2-a613-69e8b7bb9b71",
  }).primaryEventType, event.primaryEventType);
});

test("Via Norte: intrusão genérica no balcão não vira alerta de prevenção de perdas", () => {
  const event = counterEvent({
    primaryEventType: "zone_intrusion",
    headline: "Possível ocultação/consumo na bancada do açougue",
    summary: "Duas pessoas na zona, uma com bolsa, interação provável com mercadorias, sem retirada confirmada.",
    observations: [observation("Duas pessoas próximas ao balcão; uma pessoa carrega bolsa pessoal.")],
  });
  assert.equal(
    guardViaNorteUnverifiedCounterMovement(event, viaNorte).primaryEventType,
    "no_relevant_change",
  );
});

test("Via Norte: ocultação efetivamente descrita na zona permanece", () => {
  const event = counterEvent({
    primaryEventType: "zone_intrusion",
    headline: "Produto escondido em bolsa pessoal",
    observations: [observation("Pessoa colocou produto dentro da bolsa pessoal no balcão.")],
  });
  assert.equal(
    guardViaNorteUnverifiedCounterMovement(event, viaNorte).primaryEventType,
    "zone_intrusion",
  );
});

test("Via Norte: atendimento e chegada normal de pessoa não geram alerta", () => {
  const event = counterEvent({
    primaryEventType: "person_entered",
    headline: "Atendimento com balcão no açougue",
    summary: "Duas pessoas aproximaram-se do balcão; clientes interagem com mercadorias normalmente.",
    observations: [observation("Pessoa aproxima-se da área de atendimento do açougue.")],
  });
  assert.equal(
    guardViaNorteUnverifiedCounterMovement(event, viaNorte).primaryEventType,
    "no_relevant_change",
  );
});

test("Via Norte: saída normal do atendimento não gera alerta", () => {
  const event = counterEvent({
    primaryEventType: "person_exited",
    headline: "Pessoa sai do balcão",
    observations: [observation("Pessoa deixa a área de atendimento sem interação de interesse.")],
  });
  assert.equal(
    guardViaNorteUnverifiedCounterMovement(event, viaNorte).primaryEventType,
    "no_relevant_change",
  );
});
